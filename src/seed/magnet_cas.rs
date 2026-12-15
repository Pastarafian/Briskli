use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::crypto::openssl_ffi::{fill_os_random, random_bytes, SslCtx};
use crate::crypto::shamir_gf256::{reconstruct_secret_32, split_secret_32, ShamirShare};
use crate::crypto::suite_01_hybrid::{
    build_or_load_project_server_ctx as build_s01_tls_ctx, xchacha20_poly1305_open,
    xchacha20_poly1305_seal, SlhDsaRootSigner,
};
use crate::crypto::suite_02_cnsa2::{
    aes256_gcm_open_det, aes256_gcm_seal_det,
    build_or_load_project_server_ctx as build_s02_tls_ctx, SlhDsaCnsa2Signer,
};
use crate::crypto::{ct_eq_bytes, hex_decode, hex_encode, hmac_sha384, sha384_bytes, SuiteId};
use crate::telemetry::log_stream::{utc_now_iso8601, LogInput, LogStreamHub};
use crate::vault::git_vault::validate_airgap_html_safety;
use crate::vault::lock_table::GlobalLockTable;

const CHUNK_SIZE: usize = 16 * 1024;
const SEED_MAGIC: &[u8; 4] = b"BRKS";
const SHAMIR_K: u8 = 3;
const SHAMIR_N: u8 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MagnetDescriptor {
    pub rel_path: String,
    pub sha384: String,
    pub byte_len: usize,
    pub chunk_count: usize,
    pub pub_fp16: String,
    pub magnet_uri: String,
    pub slhdsa_sig_b64: String,
}

pub type SeedManifestEntry = MagnetDescriptor;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedUpdateEntry {
    pub rel_path: String,
    pub new_sha384: String,
    pub byte_len: usize,
    pub pub_fp16: String,
    pub slhdsa_sig_b64: String,
    pub signed_utc: String,
}

#[derive(Debug, Clone)]
pub enum HealOutcome {
    Intact,
    PermissionsReLocked {
        rel_path: String,
    },
    RotatedSignedUpdate {
        rel_path: String,
        old_sha384: String,
        new_sha384: String,
        new_bytes: Vec<u8>,
        new_magnet: MagnetDescriptor,
        quorum_shares_used: u8,
    },
    TamperRevertedFromMagnet {
        rel_path: String,
        expected_sha384: String,
        tampered_sha384: String,
        magnet_uri: String,
        chunks_restored: usize,
        quorum_shares_used: u8,
    },
}

#[allow(dead_code)]
pub struct VaultTlsMaterial {
    pub ssl_ctx: Arc<SslCtx>,
    pub spki_pin: String,
    pub bridge_spki_pin: String,
    pub primary_pem_path: Option<PathBuf>,
    pub bridge_pem_path: Option<PathBuf>,
    pub dual_leaf_attest: String,
    pub cmvp_warning: Option<&'static str>,
}

#[allow(dead_code)]
pub struct ProjectCustodyVault {
    workspace_root: PathBuf,
    vault_dir: PathBuf,
    suite: SuiteId,
    pub_der: Vec<u8>,
    pub_fp16: String,
    commitment_sha384: [u8; 48],
    ram_share_1: ShamirShare,
    logs: Arc<LogStreamHub>,
    io_mutex: Mutex<()>,
}

impl ProjectCustodyVault {
    pub fn init_or_load(
        workspace_root: &Path,
        suite: SuiteId,
        logs: Arc<LogStreamHub>,
    ) -> Result<Arc<Self>, String> {
        Self::init_or_load_at(workspace_root, &workspace_root.join(".briskli"), suite, logs)
    }

    pub fn init_or_load_at(
        workspace_root: &Path,
        vault_dir: &Path,
        suite: SuiteId,
        logs: Arc<LogStreamHub>,
    ) -> Result<Arc<Self>, String> {
        let vault_dir = vault_dir.to_path_buf();
        let keys_dir = vault_dir.join("keys");
        let shares_dir = vault_dir.join("shares");
        let seeds_dir = vault_dir.join("seeds");
        fs::create_dir_all(&keys_dir).map_err(|e| format!("mkdir keys: {e}"))?;
        fs::create_dir_all(&shares_dir).map_err(|e| format!("mkdir shares: {e}"))?;
        fs::create_dir_all(&seeds_dir).map_err(|e| format!("mkdir seeds: {e}"))?;

        let commit_path = shares_dir.join("commitment.sha384");
        let pub_path = keys_dir.join("slh_dsa_pub.der");
        let priv_seal_path = keys_dir.join("slh_dsa_priv.seal");
        let share_ram_backup_path = shares_dir.join("share_1_boot.share");

        if commit_path.is_file() && pub_path.is_file() && priv_seal_path.is_file() && share_ram_backup_path.is_file() {
            let commit_bytes = fs::read(&commit_path).map_err(|e| format!("read commit: {e}"))?;
            if commit_bytes.len() != 48 {
                return Err("Invalid Shamir commitment length".to_string());
            }
            let mut commitment_sha384 = [0u8; 48];
            commitment_sha384.copy_from_slice(&commit_bytes);
            let s1_bytes = fs::read(&share_ram_backup_path).map_err(|e| format!("read share_1: {e}"))?;
            let ram_share_1 = ShamirShare::from_bytes(&s1_bytes)?;
            let pub_der = fs::read(&pub_path).map_err(|e| format!("read pub_der: {e}"))?;
            let pub_fp16 = hex_encode(&sha384_bytes(&pub_der)[..8]);

            logs.record(LogInput {
                tab_id: 1,
                category: "SHAMIR_QUORUM",
                suite: suite.label(),
                kem_group: suite.expected_kem(),
                method: "INIT",
                uri: "/__briskli/shamir/3-of-5",
                status: 200,
                bytes: 48,
                duration_us: 0,
                etag: "",
                page_title: "",
                magnet_xt: &format!("urn:slhdsa256s:{pub_fp16}"),
                message: "Loaded existing 3-of-5 Shamir GF(2^8) custody commitment & SLH-DSA root key",
            });

            return Ok(Arc::new(Self {
                workspace_root: workspace_root.to_path_buf(),
                vault_dir,
                suite,
                pub_der,
                pub_fp16,
                commitment_sha384,
                ram_share_1,
                logs,
                io_mutex: Mutex::new(()),
            }));
        }

        // Fresh initialization: generate MasterProxySealKey + split 3-of-5 Shamir shares + SLH-DSA keypair
        let mut master = Zeroizing::new([0u8; 32]);
        random_bytes(&mut *master)?;
        let (shares, commitment_sha384) = split_secret_32(&*master, SHAMIR_K, SHAMIR_N)?;

        let (pub_der, pub_fp16, priv_der) = match suite {
            SuiteId::Suite01AgileHybridPqc => {
                let s = SlhDsaRootSigner::generate()?;
                (s.public_der().to_vec(), s.pub_fingerprint16(), s.export_private_der()?)
            }
            SuiteId::Suite02Cnsa2StrictPqc => {
                let s = SlhDsaCnsa2Signer::generate()?;
                (s.public_der().to_vec(), s.pub_fingerprint16(), s.export_private_der()?)
            }
        };

        let sealed_priv = seal_root_private_der(suite, &*master, &priv_der)?;
        fs::write(&commit_path, &commitment_sha384).map_err(|e| format!("write commit: {e}"))?;
        fs::write(&pub_path, &pub_der).map_err(|e| format!("write pub_der: {e}"))?;
        fs::write(&priv_seal_path, &sealed_priv).map_err(|e| format!("write priv_seal: {e}"))?;

        let share_names = [
            "share_1_boot.share",
            "share_2_vault.share",
            "share_3_seed.share",
            "share_4_profile.share",
            "share_5_recovery.share",
        ];
        for (share, fname) in shares.iter().zip(share_names.iter()) {
            fs::write(shares_dir.join(fname), share.to_bytes())
                .map_err(|e| format!("write {fname}: {e}"))?;
        }

        logs.record(LogInput {
            tab_id: 1,
            category: "SHAMIR_QUORUM",
            suite: suite.label(),
            kem_group: suite.expected_kem(),
            method: "SPLIT",
            uri: "/__briskli/shamir/3-of-5",
            status: 201,
            bytes: shares.len() * 33,
            duration_us: 0,
            etag: "",
            page_title: "",
            magnet_xt: &format!("urn:slhdsa256s:{pub_fp16}"),
            message: "Generated MasterProxySealKey, split 3-of-5 GF(2^8) shares, minted SLH-DSA-SHA2-256s key",
        });

        Ok(Arc::new(Self {
            workspace_root: workspace_root.to_path_buf(),
            vault_dir,
            suite,
            pub_der,
            pub_fp16,
            commitment_sha384,
            ram_share_1: shares[0].clone(),
            logs,
            io_mutex: Mutex::new(()),
        }))
    }

    #[allow(dead_code)]
    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    pub fn build_server_tls(&self) -> Result<VaultTlsMaterial, String> {
        let _guard = self.io_mutex.lock().map_err(|_| "Custody mutex poisoned")?;
        let (master_key, _) = self.reconstruct_master_key()?;
        let tls_dir = self.vault_dir.join("tls");
        match self.suite {
            SuiteId::Suite01AgileHybridPqc => {
                let blob = fs::read(self.vault_dir.join("keys").join("slh_dsa_priv.seal"))
                    .map_err(|e| format!("read slh_dsa_priv.seal: {e}"))?;
                let priv_der = open_root_private_der(self.suite, &*master_key, &blob)?;
                let signer = SlhDsaRootSigner::from_private_der(&priv_der, self.pub_der.clone())?;
                let res = build_s01_tls_ctx(&tls_dir, &*master_key, &signer)?;
                Ok(VaultTlsMaterial {
                    ssl_ctx: Arc::new(res.ctx),
                    spki_pin: res.pqc_spki_pin,
                    bridge_spki_pin: res.bridge_spki_pin,
                    primary_pem_path: res.primary_pem_path,
                    bridge_pem_path: res.bridge_pem_path,
                    dual_leaf_attest: res.dual_leaf_attest,
                    cmvp_warning: None,
                })
            }
            SuiteId::Suite02Cnsa2StrictPqc => {
                let blob = fs::read(self.vault_dir.join("keys").join("slh_dsa_priv.seal"))
                    .map_err(|e| format!("read slh_dsa_priv.seal: {e}"))?;
                let priv_der = open_root_private_der(self.suite, &*master_key, &blob)?;
                let signer = SlhDsaCnsa2Signer::from_private_der(&priv_der, self.pub_der.clone())?;
                let (ctx, pin, pem_opt, attest, warn) =
                    build_s02_tls_ctx(&tls_dir, &*master_key, &signer)?;
                Ok(VaultTlsMaterial {
                    ssl_ctx: Arc::new(ctx),
                    spki_pin: pin.clone(),
                    bridge_spki_pin: pin,
                    primary_pem_path: pem_opt.clone(),
                    bridge_pem_path: pem_opt,
                    dual_leaf_attest: attest,
                    cmvp_warning: Some(warn),
                })
            }
        }
    }

    #[allow(dead_code)]
    pub fn pub_fingerprint16(&self) -> &str {
        &self.pub_fp16
    }

    pub fn reconstruct_master_key(&self) -> Result<(Zeroizing<[u8; 32]>, u8), String> {
        let shares_dir = self.vault_dir.join("shares");
        let mut pool = vec![self.ram_share_1.clone()];
        for fname in [
            "share_2_vault.share",
            "share_3_seed.share",
            "share_4_profile.share",
            "share_5_recovery.share",
        ] {
            let p = shares_dir.join(fname);
            if p.is_file() {
                if let Ok(raw) = fs::read(&p) {
                    if let Ok(sh) = ShamirShare::from_bytes(&raw) {
                        pool.push(sh);
                    }
                }
            }
        }
        if pool.len() < SHAMIR_K as usize {
            return Err(format!(
                "Only {} Shamir shares available; quorum {} required",
                pool.len(),
                SHAMIR_K
            ));
        }
        for i in 0..pool.len() {
            for j in (i + 1)..pool.len() {
                for l in (j + 1)..pool.len() {
                    let sub = [pool[i].clone(), pool[j].clone(), pool[l].clone()];
                    if let Ok(secret) =
                        reconstruct_secret_32(&sub, SHAMIR_K, &self.commitment_sha384)
                    {
                        return Ok((secret, SHAMIR_K));
                    }
                }
            }
        }
        Err("No valid 3-of-5 Shamir share subset satisfied SHA-384 quorum commitment".to_string())
    }

    fn load_root_signer(&self, master_key: &[u8; 32]) -> Result<CachedRootSigner, String> {
        let blob = fs::read(self.vault_dir.join("keys").join("slh_dsa_priv.seal"))
            .map_err(|e| format!("read slh_dsa_priv.seal: {e}"))?;
        let priv_der = open_root_private_der(self.suite, master_key, &blob)?;
        match self.suite {
            SuiteId::Suite01AgileHybridPqc => Ok(CachedRootSigner::Suite01(
                SlhDsaRootSigner::from_private_der(&priv_der, self.pub_der.clone())?,
            )),
            SuiteId::Suite02Cnsa2StrictPqc => Ok(CachedRootSigner::Suite02(
                SlhDsaCnsa2Signer::from_private_der(&priv_der, self.pub_der.clone())?,
            )),
        }
    }

    fn load_and_sign(&self, master_key: &[u8; 32], payload: &[u8]) -> Result<Vec<u8>, String> {
        self.load_root_signer(master_key)?.sign(payload)
    }

    fn verify_manifest_sig(&self, rel_path: &str, sha384_hex: &str, byte_len: usize, sig_b64: &str) -> bool {
        let Ok(sig) = crate::crypto::base64_decode(sig_b64) else {
            return false;
        };
        let payload = canonical_sign_payload(rel_path, sha384_hex, byte_len);
        match self.suite {
            SuiteId::Suite01AgileHybridPqc => {
                SlhDsaRootSigner::verify_with_public_der(&self.pub_der, payload.as_bytes(), &sig)
                    .unwrap_or(false)
            }
            SuiteId::Suite02Cnsa2StrictPqc => {
                SlhDsaCnsa2Signer::verify_with_public_der(&self.pub_der, payload.as_bytes(), &sig)
                    .unwrap_or(false)
            }
        }
    }

    fn write_seed_container(
        &self,
        digest_raw: &[u8; 48],
        sha384_hex: &str,
        bytes: &[u8],
        master_key: &[u8; 32],
    ) -> Result<usize, String> {
        let chunk_count = ((bytes.len() + CHUNK_SIZE - 1) / CHUNK_SIZE).max(1);
        let mut container = Vec::with_capacity(64 + bytes.len() + chunk_count * 100);
        container.extend_from_slice(SEED_MAGIC);
        container.push(1);
        container.extend_from_slice(&(chunk_count as u32).to_be_bytes());
        container.extend_from_slice(&(CHUNK_SIZE as u32).to_be_bytes());
        container.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
        container.extend_from_slice(digest_raw);

        if bytes.is_empty() {
            let chunk_hash = sha384_bytes(&[]);
            let mac = chunk_mac(master_key, digest_raw, 0, &[]);
            container.extend_from_slice(&0u32.to_be_bytes());
            container.extend_from_slice(&chunk_hash);
            container.extend_from_slice(&*mac);
        } else {
            for (idx, chunk) in bytes.chunks(CHUNK_SIZE).enumerate() {
                let chunk_hash = sha384_bytes(chunk);
                let mac = chunk_mac(master_key, digest_raw, idx as u32, chunk);
                container.extend_from_slice(&(chunk.len() as u32).to_be_bytes());
                container.extend_from_slice(&chunk_hash);
                container.extend_from_slice(&*mac);
                container.extend_from_slice(chunk);
            }
        }

        let seed_path = self.vault_dir.join("seeds").join(format!("{sha384_hex}.seed"));
        let tmp_seed = self.vault_dir.join("seeds").join(format!("{sha384_hex}.seed.tmp"));
        fs::write(&tmp_seed, &container).map_err(|e| format!("write temp seed: {e}"))?;
        if fs::rename(&tmp_seed, &seed_path).is_err() {
            let _ = fs::remove_file(&tmp_seed);
            fs::write(&seed_path, &container).map_err(|e| format!("write seed: {e}"))?;
        }
        Ok(chunk_count)
    }

    fn load_manifest_map(&self) -> (BTreeMap<String, MagnetDescriptor>, usize) {
        let manifest_path = self.vault_dir.join("seeds").join("manifest.sig.jsonl");
        let mut map = BTreeMap::new();
        let mut raw_lines = 0usize;
        if let Ok(content) = fs::read_to_string(&manifest_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                raw_lines += 1;
                if let Ok(desc) = serde_json::from_str::<MagnetDescriptor>(trimmed) {
                    map.insert(desc.rel_path.clone(), desc);
                }
            }
        }
        (map, raw_lines)
    }

    fn write_manifest_compacted(&self, map: &BTreeMap<String, MagnetDescriptor>) -> Result<(), String> {
        let manifest_path = self.vault_dir.join("seeds").join("manifest.sig.jsonl");
        let tmp_path = self.vault_dir.join("seeds").join("manifest.sig.jsonl.tmp");
        let mut payload = String::new();
        for desc in map.values() {
            if let Ok(line) = serde_json::to_string(desc) {
                payload.push_str(&line);
                payload.push('\n');
            }
        }
        fs::write(&tmp_path, payload.as_bytes()).map_err(|e| format!("write temp manifest: {e}"))?;
        if fs::rename(&tmp_path, &manifest_path).is_err() {
            let _ = fs::remove_file(&tmp_path);
            fs::write(&manifest_path, payload.as_bytes()).map_err(|e| format!("write manifest: {e}"))?;
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn seed_batch(&self, items: &[(String, &Path, &[u8])]) -> Result<Vec<SeedManifestEntry>, String> {
        self.seed_batch_for_tab(items, 0, 1)
    }

    pub fn seed_batch_for_tab(
        &self,
        items: &[(String, &Path, &[u8])],
        proxy_port: u16,
        tab_id: u8,
    ) -> Result<Vec<SeedManifestEntry>, String> {
        let _guard = self.io_mutex.lock().map_err(|_| "Custody mutex poisoned")?;
        let (mut manifest_map, raw_lines) = self.load_manifest_map();
        let seeds_dir = self.vault_dir.join("seeds");

        let mut results: Vec<Option<SeedManifestEntry>> = vec![None; items.len()];
        let mut missing: Vec<(usize, [u8; 48], String)> = Vec::new();
        let mut reused = 0usize;

        for (idx, (rel_path, _disk_path, bytes)) in items.iter().enumerate() {
            let digest_raw = sha384_bytes(bytes);
            let sha384_hex = hex_encode(&digest_raw);
            let seed_ok = seeds_dir.join(format!("{sha384_hex}.seed")).is_file();
            if seed_ok {
                if let Some(existing) = manifest_map.get(rel_path) {
                    if existing.byte_len == bytes.len()
                        && existing.pub_fp16 == self.pub_fp16
                        && ct_eq_bytes(existing.sha384.as_bytes(), sha384_hex.as_bytes())
                        && self.verify_manifest_sig(rel_path, &sha384_hex, bytes.len(), &existing.slhdsa_sig_b64)
                    {
                        let mut reused_desc = existing.clone();
                        reused_desc.magnet_uri = Self::format_magnet_uri(
                            rel_path,
                            &sha384_hex,
                            &self.pub_fp16,
                            bytes.len(),
                            proxy_port,
                        );
                        results[idx] = Some(reused_desc);
                        reused += 1;
                        continue;
                    }
                }
            }
            missing.push((idx, digest_raw, sha384_hex));
        }

        if !missing.is_empty() {
            let (master_key, _) = self.reconstruct_master_key()?;
            let signer = self.load_root_signer(&*master_key)?;
            for (idx, digest_raw, sha384_hex) in &missing {
                let (rel_path, _disk_path, bytes) = &items[*idx];
                let chunk_count =
                    self.write_seed_container(digest_raw, sha384_hex, bytes, &*master_key)?;
                let payload = canonical_sign_payload(rel_path, sha384_hex, bytes.len());
                let sig = signer.sign(payload.as_bytes())?;
                let sig_b64 = crate::crypto::base64_encode(&sig);
                let magnet_uri = Self::format_magnet_uri(
                    rel_path,
                    sha384_hex,
                    &self.pub_fp16,
                    bytes.len(),
                    proxy_port,
                );
                let desc = MagnetDescriptor {
                    rel_path: rel_path.clone(),
                    sha384: sha384_hex.clone(),
                    byte_len: bytes.len(),
                    chunk_count,
                    pub_fp16: self.pub_fp16.clone(),
                    magnet_uri,
                    slhdsa_sig_b64: sig_b64,
                };
                manifest_map.insert(rel_path.clone(), desc.clone());
                results[*idx] = Some(desc);
            }
        }

        let manifest_path = seeds_dir.join("manifest.sig.jsonl");
        if !missing.is_empty() || raw_lines > manifest_map.len() || !manifest_path.is_file() {
            self.write_manifest_compacted(&manifest_map)?;
        }

        self.logs.record(LogInput {
            tab_id,
            category: "MAGNET_SEED",
            suite: self.suite.label(),
            kem_group: self.suite.expected_kem(),
            method: if missing.is_empty() { "CACHE" } else { "SEED" },
            uri: "/__briskli/seed/batch",
            status: if missing.is_empty() { 200 } else { 201 },
            bytes: items.iter().map(|i| i.2.len()).sum(),
            duration_us: 0,
            etag: "",
            page_title: "",
            magnet_xt: &format!("urn:slhdsa256s:{}", self.pub_fp16),
            message: &format!(
                "Batch custody ready: {} reused from SLH-DSA manifest cache, {} newly sealed",
                reused,
                missing.len()
            ),
        });

        Ok(results.into_iter().map(|o| o.expect("seeded descriptor")).collect())
    }

    pub fn format_magnet_uri(
        rel_path: &str,
        sha384: &str,
        pub_fp16: &str,
        byte_len: usize,
        proxy_port: u16,
    ) -> String {
        format!(
            "magnet:?xt=urn:sha384:{sha384}&xt=urn:slhdsa256s:{pub_fp16}&dn={rel_path}&xl={byte_len}&xs=https://127.0.0.1:{proxy_port}/__briskli/seed/{sha384}"
        )
    }

    pub fn seed_document(
        &self,
        rel_path: &str,
        bytes: &[u8],
        proxy_port: u16,
        tab_id: u8,
    ) -> Result<MagnetDescriptor, String> {
        let _guard = self.io_mutex.lock().map_err(|_| "Custody mutex poisoned")?;
        let (master_key, _) = self.reconstruct_master_key()?;
        self.seed_with_master_key(rel_path, bytes, proxy_port, tab_id, &*master_key)
    }

    fn seed_with_master_key(
        &self,
        rel_path: &str,
        bytes: &[u8],
        proxy_port: u16,
        tab_id: u8,
        master_key: &[u8; 32],
    ) -> Result<MagnetDescriptor, String> {
        let digest_raw = sha384_bytes(bytes);
        let sha384_hex = hex_encode(&digest_raw);
        let chunk_count = self.write_seed_container(&digest_raw, &sha384_hex, bytes, master_key)?;

        let payload = canonical_sign_payload(rel_path, &sha384_hex, bytes.len());
        let sig = self.load_and_sign(master_key, payload.as_bytes())?;
        let sig_b64 = crate::crypto::base64_encode(&sig);
        let magnet_uri = Self::format_magnet_uri(
            rel_path,
            &sha384_hex,
            &self.pub_fp16,
            bytes.len(),
            proxy_port,
        );

        let desc = MagnetDescriptor {
            rel_path: rel_path.to_string(),
            sha384: sha384_hex.clone(),
            byte_len: bytes.len(),
            chunk_count,
            pub_fp16: self.pub_fp16.clone(),
            magnet_uri: magnet_uri.clone(),
            slhdsa_sig_b64: sig_b64,
        };

        let (mut manifest_map, _) = self.load_manifest_map();
        manifest_map.insert(rel_path.to_string(), desc.clone());
        let _ = self.write_manifest_compacted(&manifest_map);

        self.logs.record(LogInput {
            tab_id,
            category: "MAGNET_SEED",
            suite: self.suite.label(),
            kem_group: self.suite.expected_kem(),
            method: "SEED",
            uri: &format!("/{rel_path}"),
            status: 201,
            bytes: bytes.len(),
            duration_us: 0,
            etag: &format!("\"sha384:{}\"", &sha384_hex[..16]),
            page_title: "",
            magnet_xt: &format!("urn:sha384:{}", &sha384_hex[..24]),
            message: &format!("Seeded {chunk_count} HMAC-authenticated chunk(s) & SLH-DSA-SHA2-256s manifest"),
        });

        Ok(desc)
    }

    pub fn read_raw_seed_container(&self, sha384_hex: &str) -> Result<Vec<u8>, String> {
        let low = sha384_hex.trim().to_ascii_lowercase();
        if low.len() != 96 || !low.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err("Invalid SHA-384 magnet xt identifier".to_string());
        }
        let seed_path = self.vault_dir.join("seeds").join(format!("{low}.seed"));
        fs::read(&seed_path).map_err(|e| format!("Seed container unavailable: {e}"))
    }

    pub fn recover_bytes_from_seed(
        &self,
        expected_sha384: &str,
        master_key: &[u8; 32],
    ) -> Result<(Vec<u8>, usize), String> {
        let blob = self.read_raw_seed_container(expected_sha384)?;
        let expected_digest = hex_decode(expected_sha384)?;
        if expected_digest.len() != 48 || blob.len() < 4 + 1 + 4 + 4 + 8 + 48 {
            return Err("Corrupted magnet seed header".to_string());
        }
        if &blob[0..4] != SEED_MAGIC || blob[4] != 1 {
            return Err("Invalid magnet seed magic/version".to_string());
        }
        let chunk_count = u32::from_be_bytes(blob[5..9].try_into().unwrap()) as usize;
        let total_len = u64::from_be_bytes(blob[13..21].try_into().unwrap()) as usize;
        let hdr_digest = &blob[21..69];
        if !ct_eq_bytes(hdr_digest, &expected_digest) {
            return Err("Magnet seed digest mismatch".to_string());
        }

        let mut pos = 69usize;
        let mut recovered = Vec::with_capacity(total_len);
        for idx in 0..chunk_count {
            if pos + 4 + 48 + 48 > blob.len() {
                return Err("Truncated magnet chunk header".to_string());
            }
            let c_len = u32::from_be_bytes(blob[pos..pos + 4].try_into().unwrap()) as usize;
            pos += 4;
            let c_hash = &blob[pos..pos + 48];
            pos += 48;
            let c_mac = &blob[pos..pos + 48];
            pos += 48;
            if pos + c_len > blob.len() {
                return Err("Truncated magnet chunk payload".to_string());
            }
            let payload = &blob[pos..pos + c_len];
            pos += c_len;

            let actual_c_hash = sha384_bytes(payload);
            if !ct_eq_bytes(&actual_c_hash, c_hash) {
                return Err(format!("Magnet chunk {idx} SHA-384 corruption"));
            }
            let expected_mac = chunk_mac(master_key, &expected_digest, idx as u32, payload);
            if !ct_eq_bytes(&*expected_mac, c_mac) {
                return Err(format!("Magnet chunk {idx} Shamir HMAC verification failed"));
            }
            recovered.extend_from_slice(payload);
        }

        if recovered.len() != total_len || !ct_eq_bytes(&sha384_bytes(&recovered), &expected_digest) {
            return Err("Reassembled magnet document failed whole-file SHA-384 seal".to_string());
        }
        Ok((recovered, chunk_count))
    }

    /// Signs a legitimate development update to `.briskli/seeds/signed_updates.jsonl` using
    /// Shamir 3-of-5 quorum reconstruction + the project stateless SLH-DSA-SHA2-256s key.
    pub fn sign_dev_document(&self, rel_path: &str, disk_path: &Path) -> Result<SignedUpdateEntry, String> {
        let _guard = self.io_mutex.lock().map_err(|_| "Custody mutex poisoned")?;
        let bytes = fs::read(disk_path).map_err(|e| format!("Read {rel_path}: {e}"))?;
        validate_airgap_html_safety(rel_path, &bytes)?;

        let digest_hex = hex_encode(&sha384_bytes(&bytes));
        let (master_key, quorum_used) = self.reconstruct_master_key()?;
        let payload = canonical_sign_payload(rel_path, &digest_hex, bytes.len());
        let sig = self.load_and_sign(&*master_key, payload.as_bytes())?;
        let sig_b64 = crate::crypto::base64_encode(&sig);

        let entry = SignedUpdateEntry {
            rel_path: rel_path.to_string(),
            new_sha384: digest_hex.clone(),
            byte_len: bytes.len(),
            pub_fp16: self.pub_fp16.clone(),
            slhdsa_sig_b64: sig_b64,
            signed_utc: utc_now_iso8601(),
        };

        let updates_path = self.vault_dir.join("seeds").join("signed_updates.jsonl");
        let line = serde_json::to_string(&entry).map_err(|e| format!("serialize update: {e}"))?;
        let mut fh = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&updates_path)
            .map_err(|e| format!("open signed_updates.jsonl: {e}"))?;
        writeln!(fh, "{line}").map_err(|e| format!("write signed_updates.jsonl: {e}"))?;

        self.logs.record(LogInput {
            tab_id: 1,
            category: "SHAMIR_QUORUM",
            suite: self.suite.label(),
            kem_group: self.suite.expected_kem(),
            method: "SIGN",
            uri: &format!("/{rel_path}"),
            status: 200,
            bytes: bytes.len(),
            duration_us: 0,
            etag: &format!("\"sha384:{}\"", &digest_hex[..16]),
            page_title: "",
            magnet_xt: &format!("urn:sha384:{}", &digest_hex[..24]),
            message: &format!("SLH-DSA-SHA2-256s signed dev rotation via {quorum_used}-of-5 Shamir quorum"),
        });

        Ok(entry)
    }

    fn verify_matching_signed_update(
        &self,
        rel_path: &str,
        candidate_sha384: &str,
        candidate_len: usize,
    ) -> Result<bool, String> {
        let updates_path = self.vault_dir.join("seeds").join("signed_updates.jsonl");
        if !updates_path.is_file() {
            return Ok(false);
        }
        let content = fs::read_to_string(&updates_path)
            .map_err(|e| format!("read signed_updates.jsonl: {e}"))?;
        for line in content.lines().rev() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(entry) = serde_json::from_str::<SignedUpdateEntry>(trimmed) {
                if entry.rel_path == rel_path
                    && entry.byte_len == candidate_len
                    && ct_eq_bytes(entry.new_sha384.as_bytes(), candidate_sha384.as_bytes())
                {
                    let Ok(sig) = crate::crypto::base64_decode(&entry.slhdsa_sig_b64) else {
                        continue;
                    };
                    let payload =
                        canonical_sign_payload(rel_path, candidate_sha384, candidate_len);
                    let valid = match self.suite {
                        SuiteId::Suite01AgileHybridPqc => SlhDsaRootSigner::verify_with_public_der(
                            &self.pub_der,
                            payload.as_bytes(),
                            &sig,
                        )?,
                        SuiteId::Suite02Cnsa2StrictPqc => {
                            SlhDsaCnsa2Signer::verify_with_public_der(
                                &self.pub_der,
                                payload.as_bytes(),
                                &sig,
                            )?
                        }
                    };
                    if valid {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }

    /// Inspects disk state against sealed SHA-384 + `+R` read-only custody:
    /// - Signed dev change (`SLH-DSA-SHA2-256s` + Shamir 3-of-5) -> auto-reseed Magnet & hot-rotate proxy origin!
    /// - Unsigned change -> auto-repair pristine file from Shamir + Magnet seed & latch ERROR #423!
    pub fn inspect_and_heal(
        &self,
        locks: &GlobalLockTable,
        rel_path: &str,
        disk_path: &Path,
        sealed_sha384: &str,
        proxy_port: u16,
        tab_id: u8,
    ) -> Result<HealOutcome, String> {
        let disk_bytes = fs::read(disk_path)
            .map_err(|e| format!("Read guarded file {rel_path}: {e}"))?;
        let actual_sha384 = hex_encode(&sha384_bytes(&disk_bytes));
        let ro_intact = GlobalLockTable::is_readonly(disk_path);

        if ct_eq_bytes(actual_sha384.as_bytes(), sealed_sha384.as_bytes()) {
            if ro_intact {
                return Ok(HealOutcome::Intact);
            }
            GlobalLockTable::set_readonly(disk_path, true)?;
            return Ok(HealOutcome::PermissionsReLocked {
                rel_path: rel_path.to_string(),
            });
        }

        let _guard = self.io_mutex.lock().map_err(|_| "Custody mutex poisoned")?;

        // Branch 1: Valid signed dev rotation (`briskli sign`)
        if self.verify_matching_signed_update(rel_path, &actual_sha384, disk_bytes.len())? {
            validate_airgap_html_safety(rel_path, &disk_bytes)?;
            let (master_key, quorum_used) = self.reconstruct_master_key()?;
            let new_magnet = self.seed_with_master_key(
                rel_path,
                &disk_bytes,
                proxy_port,
                tab_id,
                &*master_key,
            )?;
            GlobalLockTable::set_readonly(disk_path, true)?;
            return Ok(HealOutcome::RotatedSignedUpdate {
                rel_path: rel_path.to_string(),
                old_sha384: sealed_sha384.to_string(),
                new_sha384: actual_sha384,
                new_bytes: disk_bytes,
                new_magnet,
                quorum_shares_used: quorum_used,
            });
        }

        // Branch 2: Unsigned tamper -> reconstruct MasterProxySealKey via Shamir 3-of-5 and
        // automatically repair file from authenticated Magnet Seed chunks.
        let (master_key, quorum_used) = self.reconstruct_master_key()?;
        let (restored_bytes, chunks_restored) =
            self.recover_bytes_from_seed(sealed_sha384, &*master_key)?;

        let magnet_uri = Self::format_magnet_uri(
            rel_path,
            sealed_sha384,
            &self.pub_fp16,
            restored_bytes.len(),
            proxy_port,
        );

        let heal_tmp = disk_path.with_extension("heal.tmp");
        locks.with_authorized_write(disk_path, || {
            fs::write(&heal_tmp, &restored_bytes)
                .map_err(|e| format!("Write magnet repair temp: {e}"))?;
            fs::rename(&heal_tmp, disk_path)
                .map_err(|e| format!("Atomic rename magnet repair: {e}"))?;
            Ok(())
        })?;

        Ok(HealOutcome::TamperRevertedFromMagnet {
            rel_path: rel_path.to_string(),
            expected_sha384: sealed_sha384.to_string(),
            tampered_sha384: actual_sha384,
            magnet_uri,
            chunks_restored,
            quorum_shares_used: quorum_used,
        })
    }

    #[allow(dead_code)]
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }
}

fn canonical_sign_payload(rel_path: &str, sha384_hex: &str, byte_len: usize) -> String {
    format!("BRISKLI-DOC-v1\n{rel_path}\n{sha384_hex}\n{byte_len}")
}

fn chunk_mac(master_key: &[u8; 32], doc_sha384: &[u8], chunk_idx: u32, chunk: &[u8]) -> Zeroizing<[u8; 48]> {
    let mut msg = Vec::with_capacity(16 + doc_sha384.len() + 4 + chunk.len());
    msg.extend_from_slice(b"briskli-seed:");
    msg.extend_from_slice(doc_sha384);
    msg.extend_from_slice(&chunk_idx.to_be_bytes());
    msg.extend_from_slice(chunk);
    hmac_sha384(master_key, &msg)
}

enum CachedRootSigner {
    Suite01(SlhDsaRootSigner),
    Suite02(SlhDsaCnsa2Signer),
}

impl CachedRootSigner {
    fn sign(&self, payload: &[u8]) -> Result<Vec<u8>, String> {
        match self {
            Self::Suite01(s) => s.sign(payload),
            Self::Suite02(s) => s.sign(payload),
        }
    }
}

const S02_ROOT_NONCE_MAGIC: &[u8; 4] = b"S02N";

fn seal_root_private_der(suite: SuiteId, master: &[u8; 32], priv_der: &[u8]) -> Result<Vec<u8>, String> {
    let mut nonce24 = [0u8; 24];
    fill_os_random(&mut nonce24)?;
    let (ct, tag) = match suite {
        SuiteId::Suite01AgileHybridPqc => {
            xchacha20_poly1305_seal(master, &nonce24, b"briskli-slhdsa-root-v1", priv_der)?
        }
        SuiteId::Suite02Cnsa2StrictPqc => {
            nonce24[0..4].copy_from_slice(S02_ROOT_NONCE_MAGIC);
            let epoch = u32::from_be_bytes(nonce24[4..8].try_into().unwrap());
            let msg_seq = u64::from_be_bytes(nonce24[8..16].try_into().unwrap());
            aes256_gcm_seal_det(master, epoch, msg_seq, b"briskli-slhdsa-root-v1", priv_der)?
        }
    };
    let mut out = Vec::with_capacity(1 + 24 + 16 + ct.len());
    out.push(suite as u8);
    out.extend_from_slice(&nonce24);
    out.extend_from_slice(&tag);
    out.extend_from_slice(&ct);
    Ok(out)
}

fn open_root_private_der(
    suite: SuiteId,
    master: &[u8; 32],
    blob: &[u8],
) -> Result<Zeroizing<Vec<u8>>, String> {
    if blob.len() < 1 + 24 + 16 {
        return Err("Sealed SLH-DSA private key truncated".to_string());
    }
    let stored_suite = SuiteId::from_u8(blob[0])?;
    if stored_suite != suite {
        return Err(format!(
            "Dual-Suite custody boundary violation: vault sealed under {}, active is {}",
            stored_suite.label(),
            suite.label()
        ));
    }
    let nonce24: [u8; 24] = blob[1..25].try_into().unwrap();
    let tag: [u8; 16] = blob[25..41].try_into().unwrap();
    let ct = &blob[41..];
    match suite {
        SuiteId::Suite01AgileHybridPqc => {
            xchacha20_poly1305_open(master, &nonce24, b"briskli-slhdsa-root-v1", ct, &tag)
        }
        SuiteId::Suite02Cnsa2StrictPqc => {
            if &nonce24[0..4] == S02_ROOT_NONCE_MAGIC {
                let epoch = u32::from_be_bytes(nonce24[4..8].try_into().unwrap());
                let msg_seq = u64::from_be_bytes(nonce24[8..16].try_into().unwrap());
                if let Ok(pt) = aes256_gcm_open_det(master, epoch, msg_seq, b"briskli-slhdsa-root-v1", ct, &tag) {
                    return Ok(pt);
                }
            }
            aes256_gcm_open_det(master, 1, 1, b"briskli-slhdsa-root-v1", ct, &tag)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn magnet_self_heal_and_signed_rotation() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_seed_test_{uniq}"));
        fs::create_dir_all(&ws).unwrap();
        let rel = "doc.html";
        let abs = ws.join(rel);
        let v1 = b"<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>V1</title></head><body>V1</body></html>";
        fs::write(&abs, v1).unwrap();

        let logs = LogStreamHub::new(Some(&ws), false);
        let vault = ProjectCustodyVault::init_or_load(&ws, SuiteId::Suite01AgileHybridPqc, logs).unwrap();
        let locks = GlobalLockTable::new();
        locks.acquire_all(&[abs.clone()]).unwrap();
        let desc1 = vault.seed_document(rel, v1, 49152, 1).unwrap();

        // Simulate rogue tamper (strip +R and overwrite)
        GlobalLockTable::set_readonly(&abs, false).unwrap();
        fs::write(&abs, b"HACKED").unwrap();
        let out = vault
            .inspect_and_heal(&locks, rel, &abs, &desc1.sha384, 49152, 1)
            .unwrap();
        assert!(matches!(out, HealOutcome::TamperRevertedFromMagnet { .. }));
        assert_eq!(fs::read(&abs).unwrap(), v1);
        assert!(GlobalLockTable::is_readonly(&abs));

        // Simulate authorized signed dev edit
        let v2 = b"<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>V2</title></head><body>V2</body></html>";
        GlobalLockTable::set_readonly(&abs, false).unwrap();
        fs::write(&abs, v2).unwrap();
        vault.sign_dev_document(rel, &abs).unwrap();
        let out2 = vault
            .inspect_and_heal(&locks, rel, &abs, &desc1.sha384, 49152, 1)
            .unwrap();
        match out2 {
            HealOutcome::RotatedSignedUpdate { new_bytes, .. } => assert_eq!(new_bytes, v2),
            other => panic!("Expected RotatedSignedUpdate, got {other:?}"),
        }
        assert!(GlobalLockTable::is_readonly(&abs));

        locks.release_all(&[abs]);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn seed_batch_reuses_manifest_cache_and_suite02_seals_with_random_nonce() {
        let uniq = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let ws = std::env::temp_dir().join(format!("briskli_batch_seed_{uniq}"));
        fs::create_dir_all(&ws).unwrap();
        let a_path = ws.join("a.html");
        let b_path = ws.join("b.css");
        let a_bytes = b"<!DOCTYPE html><html lang=\"en\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'self';\"><title>A</title></head><body>A</body></html>";
        let b_bytes = b"body{color:rgb(0,0,0);}";
        fs::write(&a_path, a_bytes).unwrap();
        fs::write(&b_path, b_bytes).unwrap();

        let logs = LogStreamHub::new(Some(&ws), false);
        let vault = ProjectCustodyVault::init_or_load(&ws, SuiteId::Suite02Cnsa2StrictPqc, Arc::clone(&logs)).unwrap();
        let items = vec![
            ("a.html".to_string(), a_path.as_path(), &a_bytes[..]),
            ("b.css".to_string(), b_path.as_path(), &b_bytes[..]),
        ];
        let first = vault.seed_batch(&items).unwrap();
        assert_eq!(first.len(), 2);

        let second = vault.seed_batch(&items).unwrap();
        assert_eq!(second[0].slhdsa_sig_b64, first[0].slhdsa_sig_b64);
        assert_eq!(second[1].slhdsa_sig_b64, first[1].slhdsa_sig_b64);

        let manifest_txt = fs::read_to_string(ws.join(".briskli/seeds/manifest.sig.jsonl")).unwrap();
        assert_eq!(manifest_txt.lines().count(), 2);

        // Verify Suite 0x02 root key seal uses non-static S02N nonce header and opens cleanly
        let mut master = [0u8; 32];
        fill_os_random(&mut master).unwrap();
        let sealed1 = seal_root_private_der(SuiteId::Suite02Cnsa2StrictPqc, &master, b"secret-der").unwrap();
        let sealed2 = seal_root_private_der(SuiteId::Suite02Cnsa2StrictPqc, &master, b"secret-der").unwrap();
        assert_eq!(&sealed1[1..5], b"S02N");
        assert_ne!(sealed1[5..17], sealed2[5..17]);
        let opened = open_root_private_der(SuiteId::Suite02Cnsa2StrictPqc, &master, &sealed1).unwrap();
        assert_eq!(&*opened, b"secret-der");

        let _ = fs::remove_dir_all(&ws);
    }
}
