pub mod openssl_ffi;
pub mod shamir_gf256;
pub mod suite_01_hybrid;
pub mod suite_02_cnsa2;

use sha2::{Digest, Sha256, Sha384};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SuiteId {
    Suite01AgileHybridPqc = 0x01,
    Suite02Cnsa2StrictPqc = 0x02,
}

impl SuiteId {
    pub fn from_u8(val: u8) -> Result<Self, String> {
        match val {
            1 => Ok(Self::Suite01AgileHybridPqc),
            2 => Ok(Self::Suite02Cnsa2StrictPqc),
            _ => Err(format!("Unsupported PQC suite id: {val}")),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Suite01AgileHybridPqc => "0x01-AGILE_HYBRID_PQC",
            Self::Suite02Cnsa2StrictPqc => "0x02-CNSA2_STRICT_PQC",
        }
    }

    pub fn expected_kem(self) -> &'static str {
        match self {
            Self::Suite01AgileHybridPqc => "X25519MLKEM768",
            Self::Suite02Cnsa2StrictPqc => "MLKEM1024",
        }
    }
}

pub fn sha384_bytes(data: &[u8]) -> [u8; 48] {
    let mut hasher = Sha384::new();
    hasher.update(data);
    let out = hasher.finalize();
    let mut arr = [0u8; 48];
    arr.copy_from_slice(&out);
    arr
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let out = hasher.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

pub fn ct_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

pub fn hmac_sha384(key: &[u8], msg: &[u8]) -> Zeroizing<[u8; 48]> {
    const BLOCK_SIZE: usize = 128;
    let mut key_block = Zeroizing::new([0u8; BLOCK_SIZE]);
    if key.len() > BLOCK_SIZE {
        let h = sha384_bytes(key);
        key_block[..48].copy_from_slice(&h);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Zeroizing::new([0x36u8; BLOCK_SIZE]);
    let mut opad = Zeroizing::new([0x5cu8; BLOCK_SIZE]);
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha384::new();
    inner.update(&*ipad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = Sha384::new();
    outer.update(&*opad);
    outer.update(&inner_digest);
    let mut out = Zeroizing::new([0u8; 48]);
    out.copy_from_slice(&outer.finalize());
    out
}

#[allow(dead_code)]
pub fn hkdf_sha384(salt: &[u8], ikm: &[u8], info: &[u8], out_len: usize) -> Result<Zeroizing<Vec<u8>>, String> {
    if out_len == 0 || out_len > 255 * 48 {
        return Err("Invalid HKDF-SHA-384 output length".to_string());
    }
    let effective_salt = if salt.is_empty() { &[0u8; 48][..] } else { salt };
    let prk = hmac_sha384(effective_salt, ikm);
    let mut okm = Zeroizing::new(Vec::with_capacity(out_len));
    let mut t = Zeroizing::new(Vec::new());
    let mut counter: u8 = 1;
    while okm.len() < out_len {
        let mut msg = Vec::with_capacity(t.len() + info.len() + 1);
        msg.extend_from_slice(&t);
        msg.extend_from_slice(info);
        msg.push(counter);
        let block = hmac_sha384(&*prk, &msg);
        t.clear();
        t.extend_from_slice(&*block);
        let take = (out_len - okm.len()).min(48);
        okm.extend_from_slice(&block[..take]);
        counter = counter
            .checked_add(1)
            .ok_or_else(|| "HKDF counter overflow".to_string())?;
    }
    Ok(okm)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    let trimmed = s.trim();
    if trimmed.len() % 2 != 0 {
        return Err("Odd hex length".to_string());
    }
    let bytes = trimmed.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let hi = from_hex_nibble(chunk[0])?;
        let lo = from_hex_nibble(chunk[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn from_hex_nibble(b: u8) -> Result<u8, String> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(format!("Invalid hex character: {}", b as char)),
    }
}

pub fn base64_encode(input: &[u8]) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    let mut i = 0usize;
    while i < input.len() {
        let b0 = input[i] as u32;
        let b1 = if i + 1 < input.len() { input[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TBL[((n >> 18) & 63) as usize] as char);
        out.push(TBL[((n >> 12) & 63) as usize] as char);
        if i + 1 < input.len() {
            out.push(TBL[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TBL[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (idx, &c) in chunk.iter().enumerate() {
            if c == b'=' {
                pad += 1;
                vals[idx] = 0;
            } else {
                vals[idx] = match c {
                    b'A'..=b'Z' => c - b'A',
                    b'a'..=b'z' => c - b'a' + 26,
                    b'0'..=b'9' => c - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return Err("Invalid base64 byte".to_string()),
                };
            }
        }
        let n = ((vals[0] as u32) << 18)
            | ((vals[1] as u32) << 12)
            | ((vals[2] as u32) << 6)
            | (vals[3] as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if pad < 2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if pad == 0 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}
