//! Suite 0x02 CNSA2_STRICT_PQC (physically isolated from Suite 0x01).
//! KEM: MLKEM1024 (FIPS 203 L5) | Session Sig: ML-DSA-87 (FIPS 204 L5)
//! Root Software Signing: Stateless SLH-DSA-SHA2-256s (FIPS 205)
//! Symmetric AEAD: AES-256-GCM (deterministic 96-bit epoch || seq nonce)

use std::fs;
use std::net::TcpStream;
use std::path::{Path, PathBuf};

use zeroize::Zeroizing;

use super::{base64_encode, hmac_sha384, sha384_bytes};
use super::openssl_ffi::{
    aead_open_12, aead_seal_12, fill_os_random, pbkdf2_hmac_sha512, EvpPkey, OsslBioPairStream,
    SslCtx, X509Cert,
};

#[allow(dead_code)]
pub const SUITE_CODE: u8 = 0x02;
pub const TLS_GROUPS: &str = "MLKEM1024";
pub const LEAF_SIG_ALG: &str = "ML-DSA-87";
pub const ROOT_SIG_ALG: &str = "SLH-DSA-SHA2-256s";
pub const CMVP_BOUNDARY_WARNING: &str =
    "RULE 5 STATUTORY NOTICE: Suite 0x02 CNSA2_STRICT_PQC requires a CMVP FIPS 140-3 validated provider boundary for legal FIPS compliance.";

pub struct MlDsa87Identity {
    mldsa87: EvpPkey,
}

impl MlDsa87Identity {
    pub fn generate() -> Result<Self, String> {
        Ok(Self {
            mldsa87: EvpPkey::generate(LEAF_SIG_ALG)?,
        })
    }

    pub fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
        self.mldsa87.sign_pure(msg)
    }

    pub fn verify(&self, msg: &[u8], sig: &[u8]) -> Result<bool, String> {
        self.mldsa87.verify_pure(msg, sig)
    }
}

pub struct SlhDsaCnsa2Signer {
    pkey: EvpPkey,
    pub_der: Vec<u8>,
}

impl SlhDsaCnsa2Signer {
    pub fn generate() -> Result<Self, String> {
        let pkey = EvpPkey::generate(ROOT_SIG_ALG)?;
        let pub_der = pkey.to_public_der()?;
        Ok(Self { pkey, pub_der })
    }

    pub fn from_private_der(priv_der: &[u8], pub_der: Vec<u8>) -> Result<Self, String> {
        let pkey = EvpPkey::from_private_der(priv_der)?;
        Ok(Self { pkey, pub_der })
    }

    pub fn export_private_der(&self) -> Result<Zeroizing<Vec<u8>>, String> {
        self.pkey.to_private_der()
    }

    pub fn public_der(&self) -> &[u8] {
        &self.pub_der
    }

    pub fn pub_fingerprint16(&self) -> String {
        let digest = sha384_bytes(&self.pub_der);
        super::hex_encode(&digest[..8])
    }

    pub fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
        self.pkey.sign_pure(msg)
    }

    pub fn verify_with_public_der(pub_der: &[u8], msg: &[u8], sig: &[u8]) -> Result<bool, String> {
        let pk = EvpPkey::from_public_der(pub_der)?;
        pk.verify_pure(msg, sig)
    }
}

#[allow(dead_code)]
pub fn build_loopback_server_ctx() -> Result<(SslCtx, String, &'static str), String> {
    let key = EvpPkey::generate(LEAF_SIG_ALG)?;
    let cert = X509Cert::self_sign_loopback_pure(&key, "127.0.0.1")?;
    let pin = cert.spki_sha256_pin()?;
    let ctx = SslCtx::new_tls13_server(&cert, &key, TLS_GROUPS, "mldsa87")?;
    Ok((ctx, pin, CMVP_BOUNDARY_WARNING))
}

const S02_KEY_SEAL_MAGIC: &[u8; 4] = b"S2K2";

fn seal_key_s02(master: &[u8; 32], aad: &[u8], priv_der: &[u8]) -> Result<Vec<u8>, String> {
    let mut nbytes = [0u8; 12];
    fill_os_random(&mut nbytes)?;
    let epoch = u32::from_be_bytes(nbytes[0..4].try_into().unwrap());
    let msg_seq = u64::from_be_bytes(nbytes[4..12].try_into().unwrap());
    let (ct, tag) = aes256_gcm_seal_det(master, epoch, msg_seq, aad, priv_der)?;
    let mut blob = Vec::with_capacity(4 + 12 + 16 + ct.len());
    blob.extend_from_slice(S02_KEY_SEAL_MAGIC);
    blob.extend_from_slice(&nbytes);
    blob.extend_from_slice(&tag);
    blob.extend_from_slice(&ct);
    Ok(blob)
}

fn open_key_s02(master: &[u8; 32], aad: &[u8], blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    if blob.len() >= 4 + 12 + 16 && &blob[..4] == S02_KEY_SEAL_MAGIC {
        let epoch = u32::from_be_bytes(blob[4..8].try_into().unwrap());
        let msg_seq = u64::from_be_bytes(blob[8..16].try_into().unwrap());
        let tag: [u8; 16] = blob[16..32].try_into().unwrap();
        if let Ok(pt) = aes256_gcm_open_det(master, epoch, msg_seq, aad, &blob[32..], &tag) {
            return Ok(pt);
        }
    }
    if blob.len() < 20 {
        return Err("Sealed Suite 0x02 TLS private key truncated".to_string());
    }
    let epoch = u32::from_be_bytes(blob[..4].try_into().unwrap());
    let tag: [u8; 16] = blob[4..20].try_into().unwrap();
    aes256_gcm_open_det(master, epoch, 1, aad, &blob[20..], &tag)
}

pub fn build_or_load_project_server_ctx(
    tls_dir: &Path,
    master_key: &[u8; 32],
    slh_signer: &SlhDsaCnsa2Signer,
) -> Result<(SslCtx, String, Option<PathBuf>, String, &'static str), String> {
    fs::create_dir_all(tls_dir).map_err(|e| format!("mkdir s02 tls_dir: {e}"))?;
    let cert_der = tls_dir.join("s02_mldsa87_cert.der");
    let cert_pem = tls_dir.join("s02_mldsa87_cert.pem");
    let key_seal = tls_dir.join("s02_mldsa87_key.seal");
    let sig_path = tls_dir.join("s02_leaf_bind.sig");

    let mut loaded: Option<(X509Cert, EvpPkey, String)> = None;
    if cert_der.is_file() && key_seal.is_file() && sig_path.is_file() {
        if let (Ok(c_raw), Ok(k_blob), Ok(bind_sig)) = (
            fs::read(&cert_der),
            fs::read(&key_seal),
            fs::read(&sig_path),
        ) {
            if let (Ok(c), Ok(k_der)) = (
                X509Cert::from_der(&c_raw),
                open_key_s02(master_key, b"BRISKLI-TLS-S02-MLDSA87", &k_blob),
            ) {
                if let (Ok(k), Ok(pin)) = (EvpPkey::from_private_der(&k_der), c.spki_sha256_pin()) {
                    const CERT_RENEWAL_MARGIN_SECS: i64 = 86_400;
                    let fresh = !c.needs_renewal_within(CERT_RENEWAL_MARGIN_SECS);
                    let msg = format!("BRISKLI-CNSA2-LEAF-v1|{pin}");
                    if fresh
                        && SlhDsaCnsa2Signer::verify_with_public_der(
                            slh_signer.public_der(),
                            msg.as_bytes(),
                            &bind_sig,
                        )
                        .unwrap_or(false)
                    {
                        if !cert_pem.is_file() {
                            if let Ok(pem) = c.to_pem_string() {
                                let _ = fs::write(&cert_pem, pem);
                            }
                        }
                        let b64 = base64_encode(&bind_sig);
                        let attest = format!(
                            "slhdsa={}:{}",
                            slh_signer.pub_fingerprint16(),
                            &b64[..24.min(b64.len())]
                        );
                        loaded = Some((c, k, attest));
                    }
                }
            }
        }
    }

    let (cert, key, attest) = match loaded {
        Some(v) => v,
        None => {
            let k = EvpPkey::generate(LEAF_SIG_ALG)?;
            let c = X509Cert::self_sign_loopback_pure(&k, "127.0.0.1")?;
            let pin = c.spki_sha256_pin()?;
            let msg = format!("BRISKLI-CNSA2-LEAF-v1|{pin}");
            let bind_sig = slh_signer.sign(msg.as_bytes())?;
            let sealed = seal_key_s02(master_key, b"BRISKLI-TLS-S02-MLDSA87", &k.to_private_der()?)?;
            fs::write(&cert_der, c.to_der()?).map_err(|e| format!("write s02 cert der: {e}"))?;
            fs::write(&cert_pem, c.to_pem_string()?).map_err(|e| format!("write s02 cert pem: {e}"))?;
            fs::write(&key_seal, sealed).map_err(|e| format!("write s02 key seal: {e}"))?;
            fs::write(&sig_path, &bind_sig).map_err(|e| format!("write s02 bind sig: {e}"))?;
            let b64 = base64_encode(&bind_sig);
            let attest = format!(
                "slhdsa={}:{}",
                slh_signer.pub_fingerprint16(),
                &b64[..24.min(b64.len())]
            );
            (c, k, attest)
        }
    };

    let pin = cert.spki_sha256_pin()?;
    let ctx = SslCtx::new_tls13_server(&cert, &key, TLS_GROUPS, "mldsa87")?;
    Ok((ctx, pin, Some(cert_pem), attest, CMVP_BOUNDARY_WARNING))
}

pub fn connect_loopback_pinned(tcp: TcpStream, expected_pin: &str) -> Result<OsslBioPairStream, String> {
    let ctx = SslCtx::new_tls13_pinned_client(TLS_GROUPS, "mldsa87")?;
    OsslBioPairStream::connect_pinned(&ctx, tcp, expected_pin)
}

pub fn aes256_gcm_seal_det(
    key: &[u8; 32],
    epoch: u32,
    msg_seq: u64,
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, [u8; 16]), String> {
    let mut iv12 = [0u8; 12];
    iv12[..4].copy_from_slice(&epoch.to_be_bytes());
    iv12[4..12].copy_from_slice(&msg_seq.to_be_bytes());
    aead_seal_12("AES-256-GCM", key, &iv12, aad, plaintext)
}

pub fn aes256_gcm_open_det(
    key: &[u8; 32],
    epoch: u32,
    msg_seq: u64,
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; 16],
) -> Result<Zeroizing<Vec<u8>>, String> {
    let mut iv12 = [0u8; 12];
    iv12[..4].copy_from_slice(&epoch.to_be_bytes());
    iv12[4..12].copy_from_slice(&msg_seq.to_be_bytes());
    aead_open_12("AES-256-GCM", key, &iv12, aad, ciphertext, tag)
}

pub fn pbkdf2_sha512_peppered(
    password: &[u8],
    salt: &[u8],
    kms_pepper: &[u8],
    iterations: u32,
) -> Result<(Zeroizing<[u8; 32]>, &'static str), String> {
    let derived = pbkdf2_hmac_sha512(password, salt, iterations, 32)?;
    let peppered = hmac_sha384(kms_pepper, &derived);
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&pepper_slice(&pepper_bytes(&peppered)));
    Ok((out, CMVP_BOUNDARY_WARNING))
}

fn pepper_bytes(h: &[u8; 48]) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&h[..32]);
    out
}

fn pepper_slice(a: &[u8; 32]) -> [u8; 32] {
    *a
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::openssl_ffi::random_bytes;

    #[test]
    fn suite02_mldsa87_aes256gcm_and_pbkdf2_warning() {
        let id = MlDsa87Identity::generate().expect("ml-dsa-87 keygen");
        let sig = id.sign(b"cnsa2-payload").expect("ml-dsa-87 sign");
        assert!(id.verify(b"cnsa2-payload", &sig).expect("ml-dsa-87 verify"));
        assert!(!id.verify(b"bad", &sig).expect("ml-dsa-87 tamper reject"));

        let mut key = [0u8; 32];
        random_bytes(&mut key).unwrap();
        let (ct, tag) = aes256_gcm_seal_det(&key, 1, 42, b"cnsa2-aad", b"strict-level-5").unwrap();
        let pt = aes256_gcm_open_det(&key, 1, 42, b"cnsa2-aad", &ct, &tag).unwrap();
        assert_eq!(&*pt, b"strict-level-5");

        let (derived, warn) =
            pbkdf2_sha512_peppered(b"boundary-pass", b"16-byte-salt-001", b"kms-pepper", 600_000)
                .unwrap();
        assert_ne!(*derived, [0u8; 32]);
        assert!(warn.contains("CMVP FIPS 140-3"));
    }
}
