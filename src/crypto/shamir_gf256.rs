use subtle::ConstantTimeEq;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::openssl_ffi::random_bytes;
use super::sha384_bytes;

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct ShamirShare {
    pub x: u8,
    pub y: [u8; 32],
}

impl ShamirShare {
    pub fn to_bytes(&self) -> [u8; 33] {
        let mut out = [0u8; 33];
        out[0] = self.x;
        out[1..33].copy_from_slice(&self.y);
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() != 33 {
            return Err("Shamir share must be exactly 33 bytes".to_string());
        }
        if bytes[0] == 0 {
            return Err("Shamir share x-coordinate must be non-zero".to_string());
        }
        let mut y = [0u8; 32];
        y.copy_from_slice(&bytes[1..33]);
        Ok(Self { x: bytes[0], y })
    }
}

/// Constant-time GF(2^8) multiplication modulo AES polynomial x^8 + x^4 + x^3 + x + 1 (0x1b).
/// Zero lookup tables, zero secret-dependent branches, fixed 8-bit loop.
#[inline(never)]
pub fn gf256_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p: u8 = 0;
    for _ in 0..8 {
        let lsb_mask = (b & 1).wrapping_neg();
        p ^= a & lsb_mask;
        let hi_mask = (a >> 7).wrapping_neg();
        a = (a << 1) ^ (0x1b & hi_mask);
        b >>= 1;
    }
    p
}

#[inline(never)]
fn gf256_sq(a: u8) -> u8 {
    gf256_mul(a, a)
}

/// Constant-time multiplicative inverse in GF(2^8) via Fermat's Little Theorem:
/// a^254 = a^(2 + 4 + 8 + 16 + 32 + 64 + 128). Returns 0 for input 0.
#[inline(never)]
pub fn gf256_inv(a: u8) -> u8 {
    let a2 = gf256_sq(a);
    let a4 = gf256_sq(a2);
    let a8 = gf256_sq(a4);
    let a16 = gf256_sq(a8);
    let a32 = gf256_sq(a16);
    let a64 = gf256_sq(a32);
    let a128 = gf256_sq(a64);

    let t1 = gf256_mul(a2, a4);
    let t2 = gf256_mul(t1, a8);
    let t3 = gf256_mul(t2, a16);
    let t4 = gf256_mul(t3, a32);
    let t5 = gf256_mul(t4, a64);
    gf256_mul(t5, a128)
}

/// Splits a 32-byte master key into (k, n) Shamir shares over GF(2^8), returning shares and
/// the SHA-384 commitment digest over the domain-separated secret.
pub fn split_secret_32(
    secret: &[u8; 32],
    k: u8,
    n: u8,
) -> Result<(Vec<ShamirShare>, [u8; 48]), String> {
    if k < 2 || n < k || n > 16 {
        return Err("Shamir threshold requires 2 <= k <= n <= 16".to_string());
    }

    let mut commit_input = Zeroizing::new(Vec::with_capacity(64));
    commit_input.extend_from_slice(b"briskli-shamir-gf256-v1:");
    commit_input.extend_from_slice(secret);
    let commitment = sha384_bytes(&commit_input);

    let coeff_len = (k as usize - 1) * 32;
    let mut coeffs = Zeroizing::new(vec![0u8; coeff_len]);
    random_bytes(&mut coeffs)?;

    let mut shares = Vec::with_capacity(n as usize);
    for share_idx in 1..=n {
        let mut y = [0u8; 32];
        for byte_idx in 0..32 {
            // Horner evaluation: f(x) = secret + c_1*x + ... + c_{k-1}*x^{k-1}
            let mut acc = 0u8;
            for deg in (0..(k as usize - 1)).rev() {
                acc = gf256_mul(acc, share_idx) ^ coeffs[deg * 32 + byte_idx];
            }
            acc = gf256_mul(acc, share_idx) ^ secret[byte_idx];
            y[byte_idx] = acc;
        }
        shares.push(ShamirShare { x: share_idx, y });
    }

    Ok((shares, commitment))
}

/// Reconstructs the 32-byte secret using any k distinct shares and verifies the SHA-384
/// commitment in constant time (`subtle::ConstantTimeEq`).
pub fn reconstruct_secret_32(
    shares: &[ShamirShare],
    k: u8,
    expected_sha384: &[u8; 48],
) -> Result<Zeroizing<[u8; 32]>, String> {
    if k < 2 || shares.len() < k as usize {
        return Err("Insufficient Shamir shares for threshold quorum".to_string());
    }
    let active = &shares[..k as usize];
    for (i, si) in active.iter().enumerate() {
        if si.x == 0 {
            return Err("Invalid Shamir share x=0".to_string());
        }
        for sj in &active[i + 1..] {
            if si.x == sj.x {
                return Err("Duplicate Shamir share x-coordinate".to_string());
            }
        }
    }

    // Lagrange interpolation at x = 0 over GF(2^8):
    // L_i(0) = prod_{j != i} x_j / (x_j ^ x_i)
    let mut lagrange = Zeroizing::new(vec![0u8; active.len()]);
    for i in 0..active.len() {
        let xi = active[i].x;
        let mut num = 1u8;
        let mut den = 1u8;
        for (j, sj) in active.iter().enumerate() {
            if i != j {
                num = gf256_mul(num, sj.x);
                den = gf256_mul(den, sj.x ^ xi);
            }
        }
        lagrange[i] = gf256_mul(num, gf256_inv(den));
    }

    let mut out = Zeroizing::new([0u8; 32]);
    for byte_idx in 0..32 {
        let mut acc = 0u8;
        for (i, s) in active.iter().enumerate() {
            acc ^= gf256_mul(s.y[byte_idx], lagrange[i]);
        }
        out[byte_idx] = acc;
    }

    let mut commit_input = Zeroizing::new(Vec::with_capacity(64));
    commit_input.extend_from_slice(b"briskli-shamir-gf256-v1:");
    commit_input.extend_from_slice(&*out);
    let actual_commit = sha384_bytes(&commit_input);

    if !bool::from(actual_commit.ct_eq(expected_sha384)) {
        return Err("Shamir reconstruction failed constant-time SHA-384 quorum check".to_string());
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shamir_3_of_5_all_subsets_and_tamper_reject() {
        let mut secret = [0u8; 32];
        for (i, b) in secret.iter_mut().enumerate() {
            *b = (i as u8).wrapping_mul(17).wrapping_add(5);
        }
        let (shares, commit) = split_secret_32(&secret, 3, 5).expect("split 3-of-5");
        assert_eq!(shares.len(), 5);

        // Every 3-share subset out of 5 must recover exact secret
        for i in 0..5 {
            for j in (i + 1)..5 {
                for l in (j + 1)..5 {
                    let sub = [shares[i].clone(), shares[j].clone(), shares[l].clone()];
                    let rec = reconstruct_secret_32(&sub, 3, &commit).expect("reconstruct subset");
                    assert_eq!(*rec, secret);
                }
            }
        }

        // Two shares alone must fail quorum
        assert!(reconstruct_secret_32(&shares[..2], 3, &commit).is_err());

        // Single-bit tampered share must fail SHA-384 commitment
        let mut corrupted = [shares[0].clone(), shares[1].clone(), shares[2].clone()];
        corrupted[1].y[7] ^= 0x01;
        assert!(reconstruct_secret_32(&corrupted, 3, &commit).is_err());
    }
}
