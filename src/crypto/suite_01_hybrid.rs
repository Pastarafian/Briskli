//! Suite 0x01 AGILE_HYBRID_PQC (physically isolated from Suite 0x02).
//! KEM: X25519MLKEM768 | Session Sig: Composite Ed25519 + ML-DSA-65
//! Root Software Signing: Stateless SLH-DSA-SHA2-256s (FIPS 205)
//! Symmetric AEAD: XChaCha20-Poly1305

use std::fs;
use std::net::TcpStream;
use std::path::{Path, PathBuf};

use subtle::Choice;
use zeroize::Zeroizing;

use super::openssl_ffi::{
    aead_open_12, aead_seal_12, random_bytes, EvpPkey, OsslBioPairStream, SslCtx, X509Cert,
};
use super::{base64_encode, sha384_bytes};

#[allow(dead_code)]
pub const SUITE_CODE: u8 = 0x01;
pub const TLS_GROUPS: &str = "X25519MLKEM768";
pub const LEAF_SIG_ALG: &str = "ML-DSA-65";
pub const ROOT_SIG_ALG: &str = "SLH-DSA-SHA2-256s";

pub struct CompositeIdentity {
    ed25519: EvpPkey,
    mldsa65: EvpPkey,
}

impl CompositeIdentity {
    pub fn generate() -> Result<Self, String> {
        Ok(Self {
            ed25519: EvpPkey::generate("ED25519")?,
            mldsa65: EvpPkey::generate(LEAF_SIG_ALG)?,
        })
    }

    pub fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
        let ed_sig = self.ed25519.sign_pure(msg)?;
        let ml_sig = self.mldsa65.sign_pure(msg)?;
        let ed_len = (ed_sig.len() as u32).to_be_bytes();
        let mut out = Vec::with_capacity(4 + ed_sig.len() + ml_sig.len());
        out.extend_from_slice(&ed_len);
        out.extend_from_slice(&ed_sig);
        out.extend_from_slice(&ml_sig);
        Ok(out)
    }

    pub fn verify(&self, msg: &[u8], combined: &[u8]) -> Result<bool, String> {
        if combined.len() < 8 {
            return Ok(false);
        }
        let ed_len = u32::from_be_bytes([combined[0], combined[1], combined[2], combined[3]]) as usize;
        if 4 + ed_len > combined.len() {
            return Ok(false);
        }
        let ed_sig = &combined[4..4 + ed_len];
        let ml_sig = &combined[4 + ed_len..];
        let ok_ed = Choice::from(self.ed25519.verify_pure(msg, ed_sig)? as u8);
        let ok_ml = Choice::from(self.mldsa65.verify_pure(msg, ml_sig)? as u8);
        Ok(bool::from(ok_ed & ok_ml))
    }
}

pub struct SlhDsaRootSigner {
    pkey: EvpPkey,
    pub_der: Vec<u8>,
}

impl SlhDsaRootSigner {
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
        let pub_key = EvpPkey::from_public_der(pub_der)?;
        pub_key.verify_pure(msg, sig)
    }
}

pub struct Suite01ServerTls {
    pub ctx: SslCtx,
    pub pqc_spki_pin: String,
    pub bridge_spki_pin: String,
    pub bridge_pem_path: Option<PathBuf>,
    pub primary_pem_path: Option<PathBuf>,
    pub dual_leaf_attest: String,
}

const S01_SIGALGS_DUAL: &str = "mldsa65:ecdsa_secp384r1_sha384:ecdsa_secp256r1_sha256";

#[allow(dead_code)]
pub fn build_loopback_server_ctx() -> Result<(SslCtx, String), String> {
    let key = EvpPkey::generate(LEAF_SIG_ALG)?;
    let cert = X509Cert::self_sign_loopback_pure(&key, "127.0.0.1")?;
    let pin = cert.spki_sha256_pin()?;
    let bridge_key = EvpPkey::generate_ec_curve("P-384")?;
    let bridge_cert = X509Cert::self_sign_loopback_sha384(&bridge_key, "127.0.0.1")?;
    let ctx = SslCtx::new_tls13_dual_leaf_server(
        &cert,
        &key,
        &bridge_cert,
        &bridge_key,
        TLS_GROUPS,
        S01_SIGALGS_DUAL,
    )?;
    Ok((ctx, pin))
}

fn seal_key_s01(master: &[u8; 32], aad: &[u8], priv_der: &[u8]) -> Result<Vec<u8>, String> {
    let mut nonce24 = [0u8; 24];
    random_bytes(&mut nonce24)?;
    let (ct, tag) = xchacha20_poly1305_seal(master, &nonce24, aad, priv_der)?;
    let mut blob = Vec::with_capacity(24 + 16 + ct.len());
    blob.extend_from_slice(&nonce24);
    blob.extend_from_slice(&tag);
    blob.extend_from_slice(&ct);
    Ok(blob)
}

fn open_key_s01(master: &[u8; 32], aad: &[u8], blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    if blob.len() < 40 {
        return Err("Sealed Suite 0x01 TLS private key truncated".to_string());
    }
    let nonce24: [u8; 24] = blob[..24].try_into().unwrap();
    let tag: [u8; 16] = blob[24..40].try_into().unwrap();
    xchacha20_poly1305_open(master, &nonce24, aad, &blob[40..], &tag)
}

pub fn build_or_load_project_server_ctx(
    tls_dir: &Path,
    master_key: &[u8; 32],
    slh_signer: &SlhDsaRootSigner,
) -> Result<Suite01ServerTls, String> {
    fs::create_dir_all(tls_dir).map_err(|e| format!("mkdir tls_dir: {e}"))?;
    let p_cert_der = tls_dir.join("s01_mldsa65_cert.der");
    let p_cert_pem = tls_dir.join("s01_mldsa65_cert.pem");
    let p_key_seal = tls_dir.join("s01_mldsa65_key.seal");
    let b_cert_der = tls_dir.join("s01_bridge_p384_cert.der");
    let b_cert_pem = tls_dir.join("s01_bridge_p384_cert.pem");
    let b_key_seal = tls_dir.join("s01_bridge_p384_key.seal");
    let sig_path = tls_dir.join("s01_dual_bind.sig");

    let mut loaded: Option<(X509Cert, EvpPkey, X509Cert, EvpPkey, String)> = None;
    if p_cert_der.is_file()
        && p_key_seal.is_file()
        && b_cert_der.is_file()
        && b_key_seal.is_file()
        && sig_path.is_file()
    {
        if let (Ok(pc_raw), Ok(pk_blob), Ok(bc_raw), Ok(bk_blob), Ok(bind_sig)) = (
            fs::read(&p_cert_der),
            fs::read(&p_key_seal),
            fs::read(&b_cert_der),
            fs::read(&b_key_seal),
            fs::read(&sig_path),
        ) {
            if let (Ok(pc), Ok(bc), Ok(pk_der), Ok(bk_der)) = (
                X509Cert::from_der(&pc_raw),
                X509Cert::from_der(&bc_raw),
                open_key_s01(master_key, b"BRISKLI-TLS-S01-MLDSA65", &pk_blob),
                open_key_s01(master_key, b"BRISKLI-TLS-S01-P384", &bk_blob),
            ) {
                if let (Ok(pk), Ok(bk), Ok(p_pin), Ok(b_pin)) = (
                    EvpPkey::from_private_der(&pk_der),
                    EvpPkey::from_private_der(&bk_der),
                    pc.spki_sha256_pin(),
                    bc.spki_sha256_pin(),
                ) {
                    const CERT_RENEWAL_MARGIN_SECS: i64 = 86_400;
                    let certs_fresh = !pc.needs_renewal_within(CERT_RENEWAL_MARGIN_SECS)
                        && !bc.needs_renewal_within(CERT_RENEWAL_MARGIN_SECS);
                    let msg = format!("BRISKLI-DUAL-LEAF-v1|{p_pin}|{b_pin}");
                    if certs_fresh
                        && SlhDsaRootSigner::verify_with_public_der(
                            slh_signer.public_der(),
                            msg.as_bytes(),
                            &bind_sig,
                        )
                        .unwrap_or(false)
                    {
                        if !p_cert_pem.is_file() {
                            if let Ok(pem) = pc.to_pem_string() {
                                let _ = fs::write(&p_cert_pem, pem);
                            }
                        }
                        if !b_cert_pem.is_file() {
                            if let Ok(pem) = bc.to_pem_string() {
                                let _ = fs::write(&b_cert_pem, pem);
                            }
                        }
                        let attest = format!(
                            "slhdsa={}:{}",
                            slh_signer.pub_fingerprint16(),
                            &base64_encode(&bind_sig)[..24.min(base64_encode(&bind_sig).len())]
                        );
                        loaded = Some((pc, pk, bc, bk, attest));
                    }
                }
            }
        }
    }

    let (primary_cert, primary_key, bridge_cert, bridge_key, attest) = match loaded {
        Some(v) => v,
        None => {
            let pk = EvpPkey::generate(LEAF_SIG_ALG)?;
            let pc = X509Cert::self_sign_loopback_pure(&pk, "127.0.0.1")?;
            let bk = EvpPkey::generate_ec_curve("P-384")?;
            let bc = X509Cert::self_sign_loopback_sha384(&bk, "127.0.0.1")?;

            let p_pin = pc.spki_sha256_pin()?;
            let b_pin = bc.spki_sha256_pin()?;
            let msg = format!("BRISKLI-DUAL-LEAF-v1|{p_pin}|{b_pin}");
            let bind_sig = slh_signer.sign(msg.as_bytes())?;

            let pk_seal = seal_key_s01(master_key, b"BRISKLI-TLS-S01-MLDSA65", &pk.to_private_der()?)?;
            let bk_seal = seal_key_s01(master_key, b"BRISKLI-TLS-S01-P384", &bk.to_private_der()?)?;
            fs::write(&p_cert_der, pc.to_der()?).map_err(|e| format!("write s01 cert der: {e}"))?;
            fs::write(&p_cert_pem, pc.to_pem_string()?).map_err(|e| format!("write s01 cert pem: {e}"))?;
            fs::write(&p_key_seal, pk_seal).map_err(|e| format!("write s01 key seal: {e}"))?;
            fs::write(&b_cert_der, bc.to_der()?).map_err(|e| format!("write s01 bridge der: {e}"))?;
            fs::write(&b_cert_pem, bc.to_pem_string()?).map_err(|e| format!("write s01 bridge pem: {e}"))?;
            fs::write(&b_key_seal, bk_seal).map_err(|e| format!("write s01 bridge seal: {e}"))?;
            fs::write(&sig_path, &bind_sig).map_err(|e| format!("write s01 bind sig: {e}"))?;

            let b64 = base64_encode(&bind_sig);
            let attest = format!(
                "slhdsa={}:{}",
                slh_signer.pub_fingerprint16(),
                &b64[..24.min(b64.len())]
            );
            (pc, pk, bc, bk, attest)
        }
    };

    let pqc_spki_pin = primary_cert.spki_sha256_pin()?;
    let bridge_spki_pin = bridge_cert.spki_sha256_pin()?;
    let ctx = SslCtx::new_tls13_dual_leaf_server(
        &primary_cert,
        &primary_key,
        &bridge_cert,
        &bridge_key,
        TLS_GROUPS,
        S01_SIGALGS_DUAL,
    )?;

    Ok(Suite01ServerTls {
        ctx,
        pqc_spki_pin,
        bridge_spki_pin,
        bridge_pem_path: Some(b_cert_pem),
        primary_pem_path: Some(p_cert_pem),
        dual_leaf_attest: attest,
    })
}

pub fn connect_loopback_pinned(tcp: TcpStream, expected_pin: &str) -> Result<OsslBioPairStream, String> {
    connect_loopback_pinned_with_sigalgs(tcp, expected_pin, "mldsa65")
}

pub fn connect_loopback_pinned_with_sigalgs(
    tcp: TcpStream,
    expected_pin: &str,
    sigalgs: &str,
) -> Result<OsslBioPairStream, String> {
    let ctx = SslCtx::new_tls13_pinned_client(TLS_GROUPS, sigalgs)?;
    OsslBioPairStream::connect_pinned(&ctx, tcp, expected_pin)
}

#[inline(always)]
fn qround(s: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(16);

    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(12);

    s[a] = s[a].wrapping_add(s[b]);
    s[d] ^= s[a];
    s[d] = s[d].rotate_left(8);

    s[c] = s[c].wrapping_add(s[d]);
    s[b] ^= s[c];
    s[b] = s[b].rotate_left(7);
}

#[inline(never)]
fn hchacha20(key: &[u8; 32], nonce16: &[u8; 16]) -> Zeroizing<[u8; 32]> {
    let mut s = [0u32; 16];
    s[0] = 0x6170_7865;
    s[1] = 0x3320_646e;
    s[2] = 0x7962_2d32;
    s[3] = 0x6b20_6574;
    for i in 0..8 {
        s[4 + i] = u32::from_le_bytes([
            key[i * 4],
            key[i * 4 + 1],
            key[i * 4 + 2],
            key[i * 4 + 3],
        ]);
    }
    for i in 0..4 {
        s[12 + i] = u32::from_le_bytes([
            nonce16[i * 4],
            nonce16[i * 4 + 1],
            nonce16[i * 4 + 2],
            nonce16[i * 4 + 3],
        ]);
    }

    for _ in 0..10 {
        qround(&mut s, 0, 4, 8, 12);
        qround(&mut s, 1, 5, 9, 13);
        qround(&mut s, 2, 6, 10, 14);
        qround(&mut s, 3, 7, 11, 15);
        qround(&mut s, 0, 5, 10, 15);
        qround(&mut s, 1, 6, 11, 12);
        qround(&mut s, 2, 7, 8, 13);
        qround(&mut s, 3, 4, 9, 14);
    }

    let mut out = Zeroizing::new([0u8; 32]);
    for i in 0..4 {
        out[i * 4..i * 4 + 4].copy_from_slice(&s[i].to_le_bytes());
    }
    for i in 0..4 {
        out[16 + i * 4..16 + i * 4 + 4].copy_from_slice(&s[12 + i].to_le_bytes());
    }
    out
}

pub fn xchacha20_poly1305_seal(
    key: &[u8; 32],
    nonce24: &[u8; 24],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, [u8; 16]), String> {
    let n16: [u8; 16] = nonce24[..16].try_into().unwrap();
    let subkey = hchacha20(key, &n16);
    let mut iv12 = [0u8; 12];
    iv12[4..12].copy_from_slice(&nonce24[16..24]);
    aead_seal_12("ChaCha20-Poly1305", &subkey, &iv12, aad, plaintext)
}

pub fn xchacha20_poly1305_open(
    key: &[u8; 32],
    nonce24: &[u8; 24],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; 16],
) -> Result<Zeroizing<Vec<u8>>, String> {
    let n16: [u8; 16] = nonce24[..16].try_into().unwrap();
    let subkey = hchacha20(key, &n16);
    let mut iv12 = [0u8; 12];
    iv12[4..12].copy_from_slice(&nonce24[16..24]);
    aead_open_12("ChaCha20-Poly1305", &subkey, &iv12, aad, ciphertext, tag)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::openssl_ffi::random_bytes;

    #[test]
    fn suite01_composite_slhdsa_and_xchacha_roundtrip() {
        let id = CompositeIdentity::generate().expect("composite keygen");
        let msg = b"briskli-suite-01-session-transcript";
        let sig = id.sign(msg).expect("composite sign");
        assert!(id.verify(msg, &sig).expect("composite verify"));
        assert!(!id.verify(b"tampered", &sig).expect("composite tamper reject"));

        let root = SlhDsaRootSigner::generate().expect("slh-dsa-sha2-256s keygen");
        let root_sig = root.sign(msg).expect("slh-dsa sign");
        assert!(SlhDsaRootSigner::verify_with_public_der(root.public_der(), msg, &root_sig)
            .expect("slh-dsa verify"));

        let mut key = [0u8; 32];
        let mut nonce = [0u8; 24];
        random_bytes(&mut key).unwrap();
        random_bytes(&mut nonce).unwrap();
        let (ct, tag) = xchacha20_poly1305_seal(&key, &nonce, b"aad", b"hybrid-pqc-secret").unwrap();
        let pt = xchacha20_poly1305_open(&key, &nonce, b"aad", &ct, &tag).unwrap();
        assert_eq!(&*pt, b"hybrid-pqc-secret");
    }
}
