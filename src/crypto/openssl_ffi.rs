#![allow(non_camel_case_types)]

use std::ffi::{CStr, CString};
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::os::raw::{c_char, c_int, c_long, c_uchar, c_ulong, c_void};
use std::ptr;
use std::time::Duration;

use zeroize::Zeroizing;

use super::{base64_encode, ct_eq_bytes, sha256_bytes};

pub const TLS1_3_VERSION: c_long = 0x0304;
const SSL_CTRL_SET_GROUPS_LIST: c_int = 92;
const SSL_CTRL_SET_SIGALGS_LIST: c_int = 98;
const SSL_CTRL_SET_MIN_PROTO_VERSION: c_int = 123;
const SSL_ERROR_WANT_READ: c_int = 2;
const SSL_ERROR_WANT_WRITE: c_int = 3;
const SSL_ERROR_ZERO_RETURN: c_int = 6;
const SSL_VERIFY_NONE: c_int = 0;

const NID_SUBJECT_ALT_NAME: c_int = 85;
const NID_BASIC_CONSTRAINTS: c_int = 87;

const EVP_CTRL_AEAD_SET_IVLEN: c_int = 0x9;
const EVP_CTRL_AEAD_GET_TAG: c_int = 0x10;
const EVP_CTRL_AEAD_SET_TAG: c_int = 0x11;
const MBSTRING_ASC: c_int = 0x1001;

#[repr(C)]
pub struct OSSL_LIB_CTX {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_PKEY_CTX {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_PKEY {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_MD_CTX {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_MD {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_CIPHER {
    _private: [u8; 0],
}
#[repr(C)]
pub struct EVP_CIPHER_CTX {
    _private: [u8; 0],
}
#[repr(C)]
pub struct BIO {
    _private: [u8; 0],
}
#[repr(C)]
pub struct BIO_METHOD {
    _private: [u8; 0],
}
#[repr(C)]
pub struct X509 {
    _private: [u8; 0],
}
#[repr(C)]
pub struct X509_NAME {
    _private: [u8; 0],
}
#[repr(C)]
pub struct X509_PUBKEY {
    _private: [u8; 0],
}
#[repr(C)]
pub struct ASN1_INTEGER {
    _private: [u8; 0],
}
#[repr(C)]
pub struct ASN1_TIME {
    _private: [u8; 0],
}
#[repr(C)]
pub struct SSL_METHOD {
    _private: [u8; 0],
}
#[repr(C)]
pub struct SSL_CTX {
    _private: [u8; 0],
}
#[repr(C)]
pub struct SSL {
    _private: [u8; 0],
}

extern "C" {
    fn RAND_bytes(buf: *mut c_uchar, num: c_int) -> c_int;
    fn ERR_get_error() -> c_ulong;
    fn ERR_error_string_n(e: c_ulong, buf: *mut c_char, len: usize);

    fn BIO_s_mem() -> *const BIO_METHOD;
    fn BIO_new(bio_type: *const BIO_METHOD) -> *mut BIO;
    fn BIO_free_all(a: *mut BIO);
    fn BIO_read(b: *mut BIO, data: *mut c_void, dlen: c_int) -> c_int;
    fn BIO_write(b: *mut BIO, data: *const c_void, dlen: c_int) -> c_int;
    fn BIO_ctrl_pending(b: *mut BIO) -> usize;
    fn BIO_new_bio_pair(
        bio1: *mut *mut BIO,
        writebuf1: usize,
        bio2: *mut *mut BIO,
        writebuf2: usize,
    ) -> c_int;

    fn EVP_PKEY_CTX_new_from_name(
        libctx: *mut OSSL_LIB_CTX,
        name: *const c_char,
        propquery: *const c_char,
    ) -> *mut EVP_PKEY_CTX;
    fn EVP_PKEY_CTX_ctrl_str(
        ctx: *mut EVP_PKEY_CTX,
        type_: *const c_char,
        value: *const c_char,
    ) -> c_int;
    fn EVP_PKEY_CTX_free(ctx: *mut EVP_PKEY_CTX);
    fn EVP_PKEY_keygen_init(ctx: *mut EVP_PKEY_CTX) -> c_int;
    fn EVP_PKEY_generate(ctx: *mut EVP_PKEY_CTX, ppkey: *mut *mut EVP_PKEY) -> c_int;
    fn EVP_PKEY_free(pkey: *mut EVP_PKEY);

    fn EVP_MD_CTX_new() -> *mut EVP_MD_CTX;
    fn EVP_MD_CTX_free(ctx: *mut EVP_MD_CTX);
    fn EVP_DigestSignInit_ex(
        ctx: *mut EVP_MD_CTX,
        pctx: *mut *mut EVP_PKEY_CTX,
        mdname: *const c_char,
        libctx: *mut OSSL_LIB_CTX,
        props: *const c_char,
        pkey: *mut EVP_PKEY,
        params: *const c_void,
    ) -> c_int;
    fn EVP_DigestSign(
        ctx: *mut EVP_MD_CTX,
        sigret: *mut c_uchar,
        siglen: *mut usize,
        tbs: *const c_uchar,
        tbslen: usize,
    ) -> c_int;
    fn EVP_DigestVerifyInit_ex(
        ctx: *mut EVP_MD_CTX,
        pctx: *mut *mut EVP_PKEY_CTX,
        mdname: *const c_char,
        libctx: *mut OSSL_LIB_CTX,
        props: *const c_char,
        pkey: *mut EVP_PKEY,
        params: *const c_void,
    ) -> c_int;
    fn EVP_DigestVerify(
        ctx: *mut EVP_MD_CTX,
        sigret: *const c_uchar,
        siglen: usize,
        tbs: *const c_uchar,
        tbslen: usize,
    ) -> c_int;

    fn i2d_PUBKEY_bio(bp: *mut BIO, pkey: *const EVP_PKEY) -> c_int;
    fn d2i_PUBKEY_bio(bp: *mut BIO, a: *mut *mut EVP_PKEY) -> *mut EVP_PKEY;
    fn i2d_PrivateKey_bio(bp: *mut BIO, pkey: *const EVP_PKEY) -> c_int;
    fn d2i_PrivateKey_bio(bp: *mut BIO, a: *mut *mut EVP_PKEY) -> *mut EVP_PKEY;

    fn X509_new() -> *mut X509;
    fn X509_free(a: *mut X509);
    fn X509_set_version(x: *mut X509, version: c_long) -> c_int;
    fn ASN1_INTEGER_set(a: *mut ASN1_INTEGER, v: c_long) -> c_int;
    fn X509_get_serialNumber(x: *mut X509) -> *mut ASN1_INTEGER;
    fn X509_gmtime_adj(s: *mut ASN1_TIME, adj: c_long) -> *mut ASN1_TIME;
    fn X509_getm_notBefore(x: *const X509) -> *mut ASN1_TIME;
    fn X509_getm_notAfter(x: *const X509) -> *mut ASN1_TIME;
    fn ASN1_TIME_diff(
        pday: *mut c_int,
        psec: *mut c_int,
        from: *const ASN1_TIME,
        to: *const ASN1_TIME,
    ) -> c_int;
    fn X509_set_pubkey(x: *mut X509, pkey: *mut EVP_PKEY) -> c_int;
    fn X509_get_subject_name(a: *const X509) -> *mut X509_NAME;
    fn X509_set_issuer_name(x: *mut X509, name: *const X509_NAME) -> c_int;
    fn X509_NAME_add_entry_by_txt(
        name: *mut X509_NAME,
        field: *const c_char,
        type_: c_int,
        bytes: *const c_uchar,
        len: c_int,
        loc: c_int,
        set: c_int,
    ) -> c_int;
    fn X509_sign(x: *mut X509, pkey: *mut EVP_PKEY, md: *const EVP_MD) -> c_int;
    fn X509_get_X509_PUBKEY(x: *const X509) -> *mut X509_PUBKEY;
    fn i2d_X509_PUBKEY_bio(bp: *mut BIO, xpk: *const X509_PUBKEY) -> c_int;
    fn i2d_X509_bio(bp: *mut BIO, x509: *const X509) -> c_int;
    fn d2i_X509_bio(bp: *mut BIO, x509: *mut *mut X509) -> *mut X509;
    fn X509V3_EXT_conf_nid(
        conf: *mut c_void,
        ctx: *mut c_void,
        ext_nid: c_int,
        value: *const c_char,
    ) -> *mut c_void;
    fn X509_add_ext(x: *mut X509, ex: *mut c_void, loc: c_int) -> c_int;
    fn X509_EXTENSION_free(a: *mut c_void);

    fn TLS_server_method() -> *const SSL_METHOD;
    fn TLS_client_method() -> *const SSL_METHOD;
    fn SSL_CTX_new(meth: *const SSL_METHOD) -> *mut SSL_CTX;
    fn SSL_CTX_free(ctx: *mut SSL_CTX);
    fn SSL_CTX_ctrl(ctx: *mut SSL_CTX, cmd: c_int, larg: c_long, parg: *mut c_void) -> c_long;
    fn SSL_CTX_use_certificate(ctx: *mut SSL_CTX, x: *mut X509) -> c_int;
    fn SSL_CTX_use_PrivateKey(ctx: *mut SSL_CTX, pkey: *mut EVP_PKEY) -> c_int;
    fn SSL_CTX_check_private_key(ctx: *const SSL_CTX) -> c_int;
    fn SSL_CTX_set_verify(ctx: *mut SSL_CTX, mode: c_int, cb: *const c_void);

    fn SSL_new(ctx: *mut SSL_CTX) -> *mut SSL;
    fn SSL_free(ssl: *mut SSL);
    fn SSL_set_bio(ssl: *mut SSL, rbio: *mut BIO, wbio: *mut BIO);
    fn SSL_accept(ssl: *mut SSL) -> c_int;
    fn SSL_connect(ssl: *mut SSL) -> c_int;
    fn SSL_read(ssl: *mut SSL, buf: *mut c_void, num: c_int) -> c_int;
    fn SSL_write(ssl: *mut SSL, buf: *const c_void, num: c_int) -> c_int;
    fn SSL_shutdown(ssl: *mut SSL) -> c_int;
    fn SSL_get_error(ssl: *const SSL, ret_code: c_int) -> c_int;
    fn SSL_get0_group_name(ssl: *mut SSL) -> *const c_char;
    fn SSL_get0_peer_certificate(ssl: *const SSL) -> *mut X509;

    fn EVP_CIPHER_fetch(
        ctx: *mut OSSL_LIB_CTX,
        algorithm: *const c_char,
        properties: *const c_char,
    ) -> *mut EVP_CIPHER;
    fn EVP_CIPHER_free(cipher: *mut EVP_CIPHER);
    fn EVP_CIPHER_CTX_new() -> *mut EVP_CIPHER_CTX;
    fn EVP_CIPHER_CTX_free(c: *mut EVP_CIPHER_CTX);
    fn EVP_CIPHER_CTX_ctrl(
        ctx: *mut EVP_CIPHER_CTX,
        type_: c_int,
        arg: c_int,
        ptr: *mut c_void,
    ) -> c_int;
    fn EVP_EncryptInit_ex2(
        ctx: *mut EVP_CIPHER_CTX,
        cipher: *const EVP_CIPHER,
        key: *const c_uchar,
        iv: *const c_uchar,
        params: *const c_void,
    ) -> c_int;
    fn EVP_EncryptUpdate(
        ctx: *mut EVP_CIPHER_CTX,
        out: *mut c_uchar,
        outl: *mut c_int,
        in_buf: *const c_uchar,
        inl: c_int,
    ) -> c_int;
    fn EVP_EncryptFinal_ex(
        ctx: *mut EVP_CIPHER_CTX,
        out: *mut c_uchar,
        outl: *mut c_int,
    ) -> c_int;
    fn EVP_DecryptInit_ex2(
        ctx: *mut EVP_CIPHER_CTX,
        cipher: *const EVP_CIPHER,
        key: *const c_uchar,
        iv: *const c_uchar,
        params: *const c_void,
    ) -> c_int;
    fn EVP_DecryptUpdate(
        ctx: *mut EVP_CIPHER_CTX,
        out: *mut c_uchar,
        outl: *mut c_int,
        in_buf: *const c_uchar,
        inl: c_int,
    ) -> c_int;
    fn EVP_DecryptFinal_ex(
        ctx: *mut EVP_CIPHER_CTX,
        outm: *mut c_uchar,
        outl: *mut c_int,
    ) -> c_int;

    fn EVP_sha384() -> *const EVP_MD;
    fn EVP_sha512() -> *const EVP_MD;
    fn PKCS5_PBKDF2_HMAC(
        pass: *const c_char,
        passlen: c_int,
        salt: *const c_uchar,
        saltlen: c_int,
        iter: c_int,
        digest: *const EVP_MD,
        keylen: c_int,
        out: *mut c_uchar,
    ) -> c_int;
}

pub fn last_openssl_error(context: &str) -> String {
    let mut codes = Vec::new();
    loop {
        let code = unsafe { ERR_get_error() };
        if code == 0 {
            break;
        }
        let mut buf = [0i8; 256];
        unsafe { ERR_error_string_n(code, buf.as_mut_ptr(), buf.len()) };
        let msg = unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        codes.push(msg);
    }
    if codes.is_empty() {
        format!("{context}: OpenSSL failure")
    } else {
        format!("{context}: {}", codes.join(" | "))
    }
}

pub fn random_bytes(buf: &mut [u8]) -> Result<(), String> {
    if buf.is_empty() {
        return Ok(());
    }
    if buf.len() > i32::MAX as usize {
        return Err("random_bytes length exceeds i32::MAX".to_string());
    }
    let ok = unsafe { RAND_bytes(buf.as_mut_ptr(), buf.len() as c_int) };
    if ok != 1 {
        return Err(last_openssl_error("RAND_bytes"));
    }
    Ok(())
}

pub fn fill_os_random(buf: &mut [u8]) -> Result<(), String> {
    random_bytes(buf)
}

pub fn pbkdf2_hmac_sha512(
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    out_len: usize,
) -> Result<Zeroizing<Vec<u8>>, String> {
    if iterations < 600_000 {
        return Err("PBKDF2-HMAC-SHA-512 requires >= 600,000 iterations".to_string());
    }
    let mut out = Zeroizing::new(vec![0u8; out_len]);
    let ok = unsafe {
        PKCS5_PBKDF2_HMAC(
            password.as_ptr() as *const c_char,
            password.len() as c_int,
            salt.as_ptr(),
            salt.len() as c_int,
            iterations as c_int,
            EVP_sha512(),
            out_len as c_int,
            out.as_mut_ptr(),
        )
    };
    if ok != 1 {
        return Err(last_openssl_error("PKCS5_PBKDF2_HMAC"));
    }
    Ok(out)
}

pub struct EvpPkey {
    raw: *mut EVP_PKEY,
}

unsafe impl Send for EvpPkey {}
unsafe impl Sync for EvpPkey {}

impl Drop for EvpPkey {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { EVP_PKEY_free(self.raw) };
            self.raw = ptr::null_mut();
        }
    }
}

impl EvpPkey {
    pub fn generate(alg: &str) -> Result<Self, String> {
        let c_alg = CString::new(alg).map_err(|_| "Invalid OpenSSL key algorithm name")?;
        let ctx = unsafe { EVP_PKEY_CTX_new_from_name(ptr::null_mut(), c_alg.as_ptr(), ptr::null()) };
        if ctx.is_null() {
            return Err(last_openssl_error(&format!("EVP_PKEY_CTX_new_from_name({alg})")));
        }
        let init_ok = unsafe { EVP_PKEY_keygen_init(ctx) };
        if init_ok != 1 {
            unsafe { EVP_PKEY_CTX_free(ctx) };
            return Err(last_openssl_error(&format!("EVP_PKEY_keygen_init({alg})")));
        }
        let mut pkey: *mut EVP_PKEY = ptr::null_mut();
        let gen_ok = unsafe { EVP_PKEY_generate(ctx, &mut pkey) };
        unsafe { EVP_PKEY_CTX_free(ctx) };
        if gen_ok != 1 || pkey.is_null() {
            return Err(last_openssl_error(&format!("EVP_PKEY_generate({alg})")));
        }
        Ok(Self { raw: pkey })
    }

    /// Generate an EC keypair for named curve (e.g., "P-384" for browser-compatible TLS 1.3 leaf bridges).
    pub fn generate_ec_curve(curve_name: &str) -> Result<Self, String> {
        let c_ec = CString::new("EC").unwrap();
        let c_param = CString::new("ec_paramgen_curve").unwrap();
        let c_curve = CString::new(curve_name).map_err(|_| "Invalid EC curve name")?;
        let ctx = unsafe { EVP_PKEY_CTX_new_from_name(ptr::null_mut(), c_ec.as_ptr(), ptr::null()) };
        if ctx.is_null() {
            return Err(last_openssl_error("EVP_PKEY_CTX_new_from_name(EC)"));
        }
        if unsafe { EVP_PKEY_keygen_init(ctx) } != 1 {
            unsafe { EVP_PKEY_CTX_free(ctx) };
            return Err(last_openssl_error("EVP_PKEY_keygen_init(EC)"));
        }
        if unsafe { EVP_PKEY_CTX_ctrl_str(ctx, c_param.as_ptr(), c_curve.as_ptr()) } <= 0 {
            unsafe { EVP_PKEY_CTX_free(ctx) };
            return Err(last_openssl_error(&format!(
                "EVP_PKEY_CTX_ctrl_str(ec_paramgen_curve={curve_name})"
            )));
        }
        let mut pkey: *mut EVP_PKEY = ptr::null_mut();
        let gen_ok = unsafe { EVP_PKEY_generate(ctx, &mut pkey) };
        unsafe { EVP_PKEY_CTX_free(ctx) };
        if gen_ok != 1 || pkey.is_null() {
            return Err(last_openssl_error(&format!("EVP_PKEY_generate(EC:{curve_name})")));
        }
        Ok(Self { raw: pkey })
    }

    pub fn sign_pure(&self, msg: &[u8]) -> Result<Vec<u8>, String> {
        let ctx = unsafe { EVP_MD_CTX_new() };
        if ctx.is_null() {
            return Err(last_openssl_error("EVP_MD_CTX_new"));
        }
        let init_ok = unsafe {
            EVP_DigestSignInit_ex(
                ctx,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                self.raw,
                ptr::null(),
            )
        };
        if init_ok != 1 {
            unsafe { EVP_MD_CTX_free(ctx) };
            return Err(last_openssl_error("EVP_DigestSignInit_ex"));
        }
        let mut sig_len: usize = 0;
        let len_ok = unsafe {
            EVP_DigestSign(
                ctx,
                ptr::null_mut(),
                &mut sig_len,
                msg.as_ptr(),
                msg.len(),
            )
        };
        if len_ok != 1 || sig_len == 0 {
            unsafe { EVP_MD_CTX_free(ctx) };
            return Err(last_openssl_error("EVP_DigestSign(len)"));
        }
        let mut sig = vec![0u8; sig_len];
        let sign_ok = unsafe {
            EVP_DigestSign(
                ctx,
                sig.as_mut_ptr(),
                &mut sig_len,
                msg.as_ptr(),
                msg.len(),
            )
        };
        unsafe { EVP_MD_CTX_free(ctx) };
        if sign_ok != 1 {
            return Err(last_openssl_error("EVP_DigestSign(out)"));
        }
        sig.truncate(sig_len);
        Ok(sig)
    }

    pub fn verify_pure(&self, msg: &[u8], sig: &[u8]) -> Result<bool, String> {
        let ctx = unsafe { EVP_MD_CTX_new() };
        if ctx.is_null() {
            return Err(last_openssl_error("EVP_MD_CTX_new"));
        }
        let init_ok = unsafe {
            EVP_DigestVerifyInit_ex(
                ctx,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                self.raw,
                ptr::null(),
            )
        };
        if init_ok != 1 {
            unsafe { EVP_MD_CTX_free(ctx) };
            return Err(last_openssl_error("EVP_DigestVerifyInit_ex"));
        }
        let v_ok = unsafe {
            EVP_DigestVerify(ctx, sig.as_ptr(), sig.len(), msg.as_ptr(), msg.len())
        };
        unsafe { EVP_MD_CTX_free(ctx) };
        if v_ok == 1 {
            Ok(true)
        } else {
            let _ = last_openssl_error("EVP_DigestVerify");
            Ok(false)
        }
    }

    pub fn to_public_der(&self) -> Result<Vec<u8>, String> {
        let bio = unsafe { BIO_new(BIO_s_mem()) };
        if bio.is_null() {
            return Err(last_openssl_error("BIO_new"));
        }
        let ok = unsafe { i2d_PUBKEY_bio(bio, self.raw) };
        if ok != 1 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("i2d_PUBKEY_bio"));
        }
        let res = read_all_bio(bio);
        unsafe { BIO_free_all(bio) };
        res
    }

    pub fn from_public_der(der: &[u8]) -> Result<Self, String> {
        let bio = write_mem_bio(der)?;
        let pkey = unsafe { d2i_PUBKEY_bio(bio, ptr::null_mut()) };
        unsafe { BIO_free_all(bio) };
        if pkey.is_null() {
            return Err(last_openssl_error("d2i_PUBKEY_bio"));
        }
        Ok(Self { raw: pkey })
    }

    pub fn to_private_der(&self) -> Result<Zeroizing<Vec<u8>>, String> {
        let bio = unsafe { BIO_new(BIO_s_mem()) };
        if bio.is_null() {
            return Err(last_openssl_error("BIO_new"));
        }
        let ok = unsafe { i2d_PrivateKey_bio(bio, self.raw) };
        if ok != 1 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("i2d_PrivateKey_bio"));
        }
        let res = read_all_bio(bio).map(Zeroizing::new);
        unsafe { BIO_free_all(bio) };
        res
    }

    pub fn from_private_der(der: &[u8]) -> Result<Self, String> {
        let bio = write_mem_bio(der)?;
        let pkey = unsafe { d2i_PrivateKey_bio(bio, ptr::null_mut()) };
        unsafe { BIO_free_all(bio) };
        if pkey.is_null() {
            return Err(last_openssl_error("d2i_PrivateKey_bio"));
        }
        Ok(Self { raw: pkey })
    }
}

fn write_mem_bio(data: &[u8]) -> Result<*mut BIO, String> {
    let bio = unsafe { BIO_new(BIO_s_mem()) };
    if bio.is_null() {
        return Err(last_openssl_error("BIO_new"));
    }
    let mut written = 0usize;
    while written < data.len() {
        let chunk = ((data.len() - written).min(i32::MAX as usize)) as c_int;
        let n = unsafe { BIO_write(bio, data[written..].as_ptr() as *const c_void, chunk) };
        if n <= 0 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("BIO_write"));
        }
        written += n as usize;
    }
    Ok(bio)
}

fn read_all_bio(bio: *mut BIO) -> Result<Vec<u8>, String> {
    let pending = unsafe { BIO_ctrl_pending(bio) };
    let mut out = vec![0u8; pending];
    let mut read_total = 0usize;
    while read_total < pending {
        let n = unsafe {
            BIO_read(
                bio,
                out[read_total..].as_mut_ptr() as *mut c_void,
                (pending - read_total) as c_int,
            )
        };
        if n <= 0 {
            return Err(last_openssl_error("BIO_read"));
        }
        read_total += n as usize;
    }
    out.truncate(read_total);
    Ok(out)
}

pub struct X509Cert {
    raw: *mut X509,
}

unsafe impl Send for X509Cert {}
unsafe impl Sync for X509Cert {}

impl Drop for X509Cert {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { X509_free(self.raw) };
            self.raw = ptr::null_mut();
        }
    }
}

impl X509Cert {
    fn add_ext_nid(x: *mut X509, nid: c_int, value: &str) -> Result<(), String> {
        let c_val = CString::new(value).map_err(|_| "Invalid X509v3 extension string")?;
        let ext = unsafe { X509V3_EXT_conf_nid(ptr::null_mut(), ptr::null_mut(), nid, c_val.as_ptr()) };
        if ext.is_null() {
            return Err(last_openssl_error(&format!("X509V3_EXT_conf_nid({nid})")));
        }
        let added = unsafe { X509_add_ext(x, ext, -1) };
        unsafe { X509_EXTENSION_free(ext) };
        if added != 1 {
            return Err(last_openssl_error(&format!("X509_add_ext({nid})")));
        }
        Ok(())
    }

    fn self_sign_loopback_with_md(
        pkey: &EvpPkey,
        common_name: &str,
        md: *const EVP_MD,
    ) -> Result<Self, String> {
        let x = unsafe { X509_new() };
        if x.is_null() {
            return Err(last_openssl_error("X509_new"));
        }
        let wrap = Self { raw: x };
        if unsafe { X509_set_version(wrap.raw, 2) } != 1 {
            return Err(last_openssl_error("X509_set_version"));
        }
        let mut serial_bytes = [0u8; 4];
        random_bytes(&mut serial_bytes)?;
        let serial = (i64::from(u32::from_be_bytes(serial_bytes)) & 0x7fff_ffff).max(1) as c_long;
        if unsafe { ASN1_INTEGER_set(X509_get_serialNumber(wrap.raw), serial) } != 1 {
            return Err(last_openssl_error("ASN1_INTEGER_set"));
        }
        if unsafe { X509_gmtime_adj(X509_getm_notBefore(wrap.raw), -60) }.is_null() {
            return Err(last_openssl_error("X509_gmtime_adj(notBefore)"));
        }
        if unsafe { X509_gmtime_adj(X509_getm_notAfter(wrap.raw), 86400 * 30) }.is_null() {
            return Err(last_openssl_error("X509_gmtime_adj(notAfter)"));
        }
        if unsafe { X509_set_pubkey(wrap.raw, pkey.raw) } != 1 {
            return Err(last_openssl_error("X509_set_pubkey"));
        }

        let name = unsafe { X509_get_subject_name(wrap.raw) };
        if name.is_null() {
            return Err(last_openssl_error("X509_get_subject_name"));
        }
        let field = CString::new("CN").unwrap();
        if unsafe {
            X509_NAME_add_entry_by_txt(
                name,
                field.as_ptr(),
                MBSTRING_ASC,
                common_name.as_ptr(),
                common_name.len() as c_int,
                -1,
                0,
            )
        } != 1
        {
            return Err(last_openssl_error("X509_NAME_add_entry_by_txt"));
        }
        if unsafe { X509_set_issuer_name(wrap.raw, name) } != 1 {
            return Err(last_openssl_error("X509_set_issuer_name"));
        }
        Self::add_ext_nid(wrap.raw, NID_BASIC_CONSTRAINTS, "critical,CA:TRUE,pathlen:0")?;
        Self::add_ext_nid(wrap.raw, NID_SUBJECT_ALT_NAME, "IP:127.0.0.1,DNS:localhost,DNS:*.localhost")?;
        if unsafe { X509_sign(wrap.raw, pkey.raw, md) } <= 0 {
            return Err(last_openssl_error("X509_sign"));
        }
        Ok(wrap)
    }

    pub fn self_sign_loopback_pure(pkey: &EvpPkey, common_name: &str) -> Result<Self, String> {
        Self::self_sign_loopback_with_md(pkey, common_name, ptr::null())
    }

    pub fn self_sign_loopback_sha384(pkey: &EvpPkey, common_name: &str) -> Result<Self, String> {
        let md = unsafe { EVP_sha384() };
        if md.is_null() {
            return Err(last_openssl_error("EVP_sha384"));
        }
        Self::self_sign_loopback_with_md(pkey, common_name, md)
    }

    pub fn to_der(&self) -> Result<Vec<u8>, String> {
        let bio = unsafe { BIO_new(BIO_s_mem()) };
        if bio.is_null() {
            return Err(last_openssl_error("BIO_new(x509)"));
        }
        let ok = unsafe { i2d_X509_bio(bio, self.raw) };
        if ok != 1 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("i2d_X509_bio"));
        }
        let res = read_all_bio(bio);
        unsafe { BIO_free_all(bio) };
        res
    }

    pub fn from_der(der: &[u8]) -> Result<Self, String> {
        let bio = write_mem_bio(der)?;
        let cert = unsafe { d2i_X509_bio(bio, ptr::null_mut()) };
        unsafe { BIO_free_all(bio) };
        if cert.is_null() {
            return Err(last_openssl_error("d2i_X509_bio"));
        }
        Ok(Self { raw: cert })
    }

    pub fn to_pem_string(&self) -> Result<String, String> {
        let der = self.to_der()?;
        let b64 = base64_encode(&der);
        let mut pem = String::from("-----BEGIN CERTIFICATE-----\n");
        for chunk in b64.as_bytes().chunks(64) {
            if let Ok(line) = std::str::from_utf8(chunk) {
                pem.push_str(line);
                pem.push('\n');
            }
        }
        pem.push_str("-----END CERTIFICATE-----\n");
        Ok(pem)
    }

    pub fn spki_sha256_pin(&self) -> Result<String, String> {
        let spki = unsafe { X509_get_X509_PUBKEY(self.raw) };
        if spki.is_null() {
            return Err(last_openssl_error("X509_get_X509_PUBKEY"));
        }
        let bio = unsafe { BIO_new(BIO_s_mem()) };
        if bio.is_null() {
            return Err(last_openssl_error("BIO_new"));
        }
        let ok = unsafe { i2d_X509_PUBKEY_bio(bio, spki) };
        if ok <= 0 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("i2d_X509_PUBKEY_bio"));
        }
        let der = read_all_bio(bio);
        unsafe { BIO_free_all(bio) };
        let der = der?;
        let digest = sha256_bytes(&der);
        Ok(format!("sha256//{}", base64_encode(&digest)))
    }

    pub fn needs_renewal_within(&self, margin_secs: i64) -> bool {
        let not_after = unsafe { X509_getm_notAfter(self.raw) };
        if not_after.is_null() {
            return true;
        }
        let mut days: c_int = 0;
        let mut secs: c_int = 0;
        let ok = unsafe { ASN1_TIME_diff(&mut days, &mut secs, ptr::null(), not_after) };
        if ok != 1 {
            return true;
        }
        let remaining = (days as i64) * 86_400 + (secs as i64);
        remaining < margin_secs
    }
}

pub struct SslCtx {
    raw: *mut SSL_CTX,
}

unsafe impl Send for SslCtx {}
unsafe impl Sync for SslCtx {}

impl Drop for SslCtx {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { SSL_CTX_free(self.raw) };
            self.raw = ptr::null_mut();
        }
    }
}

impl SslCtx {
    pub fn new_tls13_server(
        cert: &X509Cert,
        key: &EvpPkey,
        groups: &str,
        sigalgs: &str,
    ) -> Result<Self, String> {
        let wrap = Self::init_tls13_server_base(groups, sigalgs)?;
        Self::attach_leaf_pair(wrap.raw, cert, key, "primary")?;
        Ok(wrap)
    }

    /// Dual-leaf TLS 1.3 server context holding a primary PQC leaf (e.g., ML-DSA-65) plus a
    /// browser-compatible bridge leaf (e.g., P-384) over hybrid PQC X25519MLKEM768 key exchange.
    pub fn new_tls13_dual_leaf_server(
        primary_cert: &X509Cert,
        primary_key: &EvpPkey,
        bridge_cert: &X509Cert,
        bridge_key: &EvpPkey,
        groups: &str,
        sigalgs: &str,
    ) -> Result<Self, String> {
        let wrap = Self::init_tls13_server_base(groups, sigalgs)?;
        Self::attach_leaf_pair(wrap.raw, primary_cert, primary_key, "primary")?;
        Self::attach_leaf_pair(wrap.raw, bridge_cert, bridge_key, "bridge")?;
        Ok(wrap)
    }

    fn init_tls13_server_base(groups: &str, sigalgs: &str) -> Result<Self, String> {
        let ctx = unsafe { SSL_CTX_new(TLS_server_method()) };
        if ctx.is_null() {
            return Err(last_openssl_error("SSL_CTX_new(server)"));
        }
        let wrap = Self { raw: ctx };
        if unsafe { SSL_CTX_ctrl(wrap.raw, SSL_CTRL_SET_MIN_PROTO_VERSION, TLS1_3_VERSION, ptr::null_mut()) } != 1 {
            return Err(last_openssl_error("SSL_CTX_set_min_proto_version(TLS1.3)"));
        }
        let c_groups = CString::new(groups).map_err(|_| "Invalid OpenSSL groups string")?;
        if unsafe {
            SSL_CTX_ctrl(
                wrap.raw,
                SSL_CTRL_SET_GROUPS_LIST,
                0,
                c_groups.as_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error(&format!("SSL_CTX_set1_groups_list({groups})")));
        }
        let c_sigs = CString::new(sigalgs).map_err(|_| "Invalid OpenSSL sigalgs string")?;
        if unsafe {
            SSL_CTX_ctrl(
                wrap.raw,
                SSL_CTRL_SET_SIGALGS_LIST,
                0,
                c_sigs.as_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error(&format!("SSL_CTX_set1_sigalgs_list({sigalgs})")));
        }
        Ok(wrap)
    }

    fn attach_leaf_pair(
        raw_ctx: *mut SSL_CTX,
        cert: &X509Cert,
        key: &EvpPkey,
        slot_label: &str,
    ) -> Result<(), String> {
        if unsafe { SSL_CTX_use_certificate(raw_ctx, cert.raw) } != 1 {
            return Err(last_openssl_error(&format!("SSL_CTX_use_certificate({slot_label})")));
        }
        if unsafe { SSL_CTX_use_PrivateKey(raw_ctx, key.raw) } != 1 {
            return Err(last_openssl_error(&format!("SSL_CTX_use_PrivateKey({slot_label})")));
        }
        if unsafe { SSL_CTX_check_private_key(raw_ctx) } != 1 {
            return Err(last_openssl_error(&format!("SSL_CTX_check_private_key({slot_label})")));
        }
        Ok(())
    }

    pub fn new_tls13_pinned_client(groups: &str, sigalgs: &str) -> Result<Self, String> {
        let ctx = unsafe { SSL_CTX_new(TLS_client_method()) };
        if ctx.is_null() {
            return Err(last_openssl_error("SSL_CTX_new(client)"));
        }
        let wrap = Self { raw: ctx };
        if unsafe { SSL_CTX_ctrl(wrap.raw, SSL_CTRL_SET_MIN_PROTO_VERSION, TLS1_3_VERSION, ptr::null_mut()) } != 1 {
            return Err(last_openssl_error("SSL_CTX_set_min_proto_version(TLS1.3)"));
        }
        let c_groups = CString::new(groups).map_err(|_| "Invalid OpenSSL groups string")?;
        if unsafe {
            SSL_CTX_ctrl(
                wrap.raw,
                SSL_CTRL_SET_GROUPS_LIST,
                0,
                c_groups.as_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error(&format!("SSL_CTX_set1_groups_list({groups})")));
        }
        let c_sigs = CString::new(sigalgs).map_err(|_| "Invalid OpenSSL sigalgs string")?;
        if unsafe {
            SSL_CTX_ctrl(
                wrap.raw,
                SSL_CTRL_SET_SIGALGS_LIST,
                0,
                c_sigs.as_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error(&format!("SSL_CTX_set1_sigalgs_list({sigalgs})")));
        }
        // Authentication is enforced unconditionally after TLS_connect via constant-time
        // leaf X.509 SPKI sha256//... pinning in connect_pinned().
        unsafe { SSL_CTX_set_verify(wrap.raw, SSL_VERIFY_NONE, ptr::null()) };
        Ok(wrap)
    }
}

pub struct OsslBioPairStream {
    ssl: *mut SSL,
    network_bio: *mut BIO,
    tcp: TcpStream,
    negotiated_group: String,
    peer_pin: Option<String>,
}

impl Drop for OsslBioPairStream {
    fn drop(&mut self) {
        if !self.ssl.is_null() {
            unsafe { SSL_free(self.ssl) };
            self.ssl = ptr::null_mut();
        }
        if !self.network_bio.is_null() {
            unsafe { BIO_free_all(self.network_bio) };
            self.network_bio = ptr::null_mut();
        }
    }
}

impl OsslBioPairStream {
    pub fn accept(ctx: &SslCtx, tcp: TcpStream) -> Result<Self, String> {
        let mut stream = Self::new_pair(ctx, tcp)?;
        stream.run_handshake(true)?;
        stream.capture_group();
        Ok(stream)
    }

    pub fn connect_pinned(ctx: &SslCtx, tcp: TcpStream, expected_pin: &str) -> Result<Self, String> {
        let mut stream = Self::new_pair(ctx, tcp)?;
        stream.run_handshake(false)?;
        stream.capture_group();
        let got_pin = stream.extract_peer_pin()?;
        if !ct_eq_bytes(got_pin.as_bytes(), expected_pin.trim().as_bytes()) {
            return Err(format!(
                "TLS SPKI pin mismatch: expected {}, got {}",
                expected_pin.trim(),
                got_pin
            ));
        }
        stream.peer_pin = Some(got_pin);
        Ok(stream)
    }

    pub fn negotiated_group(&self) -> &str {
        &self.negotiated_group
    }

    #[allow(dead_code)]
    pub fn peer_pin(&self) -> Option<&str> {
        self.peer_pin.as_deref()
    }

    pub fn shutdown_clean(&mut self) {
        if !self.ssl.is_null() {
            let _ = self.pump_write();
            unsafe { SSL_shutdown(self.ssl) };
            let _ = self.pump_write();
        }
    }

    fn new_pair(ctx: &SslCtx, tcp: TcpStream) -> Result<Self, String> {
        let _ = tcp.set_nonblocking(false);
        let _ = tcp.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = tcp.set_write_timeout(Some(Duration::from_secs(5)));
        let _ = tcp.set_nodelay(true);
        let ssl = unsafe { SSL_new(ctx.raw) };
        if ssl.is_null() {
            return Err(last_openssl_error("SSL_new"));
        }
        let mut internal_bio: *mut BIO = ptr::null_mut();
        let mut network_bio: *mut BIO = ptr::null_mut();
        if unsafe { BIO_new_bio_pair(&mut internal_bio, 131_072, &mut network_bio, 131_072) } != 1 {
            unsafe { SSL_free(ssl) };
            return Err(last_openssl_error("BIO_new_bio_pair"));
        }
        unsafe { SSL_set_bio(ssl, internal_bio, internal_bio) };
        Ok(Self {
            ssl,
            network_bio,
            tcp,
            negotiated_group: String::new(),
            peer_pin: None,
        })
    }

    fn pump_write(&mut self) -> io::Result<usize> {
        let mut total = 0usize;
        let mut buf = [0u8; 16384];
        loop {
            let pending = unsafe { BIO_ctrl_pending(self.network_bio) };
            if pending == 0 {
                break;
            }
            let want = pending.min(buf.len()) as c_int;
            let n = unsafe { BIO_read(self.network_bio, buf.as_mut_ptr() as *mut c_void, want) };
            if n <= 0 {
                break;
            }
            self.tcp.write_all(&buf[..n as usize])?;
            total += n as usize;
        }
        if total > 0 {
            self.tcp.flush()?;
        }
        Ok(total)
    }

    fn pump_read(&mut self) -> io::Result<usize> {
        let mut buf = [0u8; 16384];
        let n = self.tcp.read(&mut buf)?;
        if n == 0 {
            return Ok(0);
        }
        let mut offset = 0usize;
        while offset < n {
            let chunk = ((n - offset).min(i32::MAX as usize)) as c_int;
            let w = unsafe {
                BIO_write(
                    self.network_bio,
                    buf[offset..n].as_ptr() as *const c_void,
                    chunk,
                )
            };
            if w <= 0 {
                return Err(io::Error::new(
                    io::ErrorKind::Other,
                    last_openssl_error("BIO_write(network)"),
                ));
            }
            offset += w as usize;
        }
        Ok(n)
    }

    fn run_handshake(&mut self, is_server: bool) -> Result<(), String> {
        for _ in 0..128 {
            self.pump_write().map_err(|e| format!("TLS pump write: {e}"))?;
            let ret = if is_server {
                unsafe { SSL_accept(self.ssl) }
            } else {
                unsafe { SSL_connect(self.ssl) }
            };
            self.pump_write().map_err(|e| format!("TLS pump write: {e}"))?;
            if ret == 1 {
                return Ok(());
            }
            let err = unsafe { SSL_get_error(self.ssl, ret) };
            match err {
                SSL_ERROR_WANT_READ => {
                    let read = self.pump_read().map_err(|e| format!("TLS read timeout/io: {e}"))?;
                    if read == 0 {
                        return Err("TLS peer closed socket during handshake".to_string());
                    }
                }
                SSL_ERROR_WANT_WRITE => {
                    let wrote = self.pump_write().map_err(|e| format!("TLS write io: {e}"))?;
                    if wrote == 0 {
                        return Err("TLS stalled waiting for write".to_string());
                    }
                }
                _ => {
                    return Err(last_openssl_error("TLS handshake"));
                }
            }
        }
        Err("TLS handshake exceeded iteration limit".to_string())
    }

    fn capture_group(&mut self) {
        let ptr = unsafe { SSL_get0_group_name(self.ssl) };
        if ptr.is_null() {
            self.negotiated_group = "UNKNOWN".to_string();
        } else {
            self.negotiated_group = unsafe { CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned();
        }
    }

    fn extract_peer_pin(&self) -> Result<String, String> {
        let cert = unsafe { SSL_get0_peer_certificate(self.ssl) };
        if cert.is_null() {
            return Err("Server presented no X.509 certificate".to_string());
        }
        let spki = unsafe { X509_get_X509_PUBKEY(cert) };
        if spki.is_null() {
            return Err(last_openssl_error("X509_get_X509_PUBKEY(peer)"));
        }
        let bio = unsafe { BIO_new(BIO_s_mem()) };
        if bio.is_null() {
            return Err(last_openssl_error("BIO_new(peer_spki)"));
        }
        let ok = unsafe { i2d_X509_PUBKEY_bio(bio, spki) };
        if ok <= 0 {
            unsafe { BIO_free_all(bio) };
            return Err(last_openssl_error("i2d_X509_PUBKEY_bio(peer)"));
        }
        let der = read_all_bio(bio);
        unsafe { BIO_free_all(bio) };
        let der = der?;
        Ok(format!("sha256//{}", base64_encode(&sha256_bytes(&der))))
    }
}

impl Read for OsslBioPairStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            let _ = self.pump_write()?;
            let want = (buf.len().min(i32::MAX as usize)) as c_int;
            let ret = unsafe { SSL_read(self.ssl, buf.as_mut_ptr() as *mut c_void, want) };
            let _ = self.pump_write()?;
            if ret > 0 {
                return Ok(ret as usize);
            }
            let err = unsafe { SSL_get_error(self.ssl, ret) };
            match err {
                SSL_ERROR_ZERO_RETURN => return Ok(0),
                SSL_ERROR_WANT_READ => {
                    let n = self.pump_read()?;
                    if n == 0 {
                        return Ok(0);
                    }
                }
                SSL_ERROR_WANT_WRITE => {
                    if self.pump_write()? == 0 {
                        return Err(io::Error::new(io::ErrorKind::WouldBlock, "TLS WANT_WRITE stalled"));
                    }
                }
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::Other,
                        last_openssl_error("SSL_read"),
                    ));
                }
            }
        }
    }
}

impl Write for OsslBioPairStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            let _ = self.pump_write()?;
            let want = (buf.len().min(16_384)) as c_int;
            let ret = unsafe { SSL_write(self.ssl, buf.as_ptr() as *const c_void, want) };
            let _ = self.pump_write()?;
            if ret > 0 {
                return Ok(ret as usize);
            }
            let err = unsafe { SSL_get_error(self.ssl, ret) };
            match err {
                SSL_ERROR_WANT_READ => {
                    let n = self.pump_read()?;
                    if n == 0 {
                        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "TLS EOF on write"));
                    }
                }
                SSL_ERROR_WANT_WRITE => {
                    if self.pump_write()? == 0 {
                        return Err(io::Error::new(io::ErrorKind::WouldBlock, "TLS WANT_WRITE stalled"));
                    }
                }
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::Other,
                        last_openssl_error("SSL_write"),
                    ));
                }
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        let _ = self.pump_write()?;
        self.tcp.flush()
    }
}

pub fn aead_seal_12(
    cipher_name: &str,
    key: &[u8; 32],
    iv12: &[u8; 12],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(Vec<u8>, [u8; 16]), String> {
    if aad.len() > i32::MAX as usize || plaintext.len() > i32::MAX as usize {
        return Err("AEAD input exceeds i32::MAX".to_string());
    }
    let c_name = CString::new(cipher_name).map_err(|_| "Invalid cipher name")?;
    let cipher = unsafe { EVP_CIPHER_fetch(ptr::null_mut(), c_name.as_ptr(), ptr::null()) };
    if cipher.is_null() {
        return Err(last_openssl_error(&format!("EVP_CIPHER_fetch({cipher_name})")));
    }
    let ctx = unsafe { EVP_CIPHER_CTX_new() };
    if ctx.is_null() {
        unsafe { EVP_CIPHER_free(cipher) };
        return Err(last_openssl_error("EVP_CIPHER_CTX_new"));
    }

    let res = (|| {
        if unsafe { EVP_EncryptInit_ex2(ctx, cipher, ptr::null(), ptr::null(), ptr::null()) } != 1 {
            return Err(last_openssl_error("EVP_EncryptInit_ex2(cipher)"));
        }
        if unsafe { EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, ptr::null_mut()) } != 1 {
            return Err(last_openssl_error("EVP_CTRL_AEAD_SET_IVLEN"));
        }
        if unsafe { EVP_EncryptInit_ex2(ctx, ptr::null(), key.as_ptr(), iv12.as_ptr(), ptr::null()) } != 1 {
            return Err(last_openssl_error("EVP_EncryptInit_ex2(key/iv)"));
        }
        let mut outlen: c_int = 0;
        if !aad.is_empty()
            && unsafe {
                EVP_EncryptUpdate(
                    ctx,
                    ptr::null_mut(),
                    &mut outlen,
                    aad.as_ptr(),
                    aad.len() as c_int,
                )
            } != 1
        {
            return Err(last_openssl_error("EVP_EncryptUpdate(aad)"));
        }
        let mut ciphertext = vec![0u8; plaintext.len() + 16];
        let mut ct_len: c_int = 0;
        if !plaintext.is_empty()
            && unsafe {
                EVP_EncryptUpdate(
                    ctx,
                    ciphertext.as_mut_ptr(),
                    &mut ct_len,
                    plaintext.as_ptr(),
                    plaintext.len() as c_int,
                )
            } != 1
        {
            return Err(last_openssl_error("EVP_EncryptUpdate(pt)"));
        }
        let mut fin_len: c_int = 0;
        if unsafe {
            EVP_EncryptFinal_ex(ctx, ciphertext[ct_len as usize..].as_mut_ptr(), &mut fin_len)
        } != 1
        {
            return Err(last_openssl_error("EVP_EncryptFinal_ex"));
        }
        ciphertext.truncate((ct_len + fin_len) as usize);
        let mut tag = [0u8; 16];
        if unsafe {
            EVP_CIPHER_CTX_ctrl(
                ctx,
                EVP_CTRL_AEAD_GET_TAG,
                16,
                tag.as_mut_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error("EVP_CTRL_AEAD_GET_TAG"));
        }
        Ok((ciphertext, tag))
    })();

    unsafe {
        EVP_CIPHER_CTX_free(ctx);
        EVP_CIPHER_free(cipher);
    }
    res
}

pub fn aead_open_12(
    cipher_name: &str,
    key: &[u8; 32],
    iv12: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; 16],
) -> Result<Zeroizing<Vec<u8>>, String> {
    if aad.len() > i32::MAX as usize || ciphertext.len() > i32::MAX as usize {
        return Err("AEAD input exceeds i32::MAX".to_string());
    }
    let c_name = CString::new(cipher_name).map_err(|_| "Invalid cipher name")?;
    let cipher = unsafe { EVP_CIPHER_fetch(ptr::null_mut(), c_name.as_ptr(), ptr::null()) };
    if cipher.is_null() {
        return Err(last_openssl_error(&format!("EVP_CIPHER_fetch({cipher_name})")));
    }
    let ctx = unsafe { EVP_CIPHER_CTX_new() };
    if ctx.is_null() {
        unsafe { EVP_CIPHER_free(cipher) };
        return Err(last_openssl_error("EVP_CIPHER_CTX_new"));
    }

    let res = (|| {
        if unsafe { EVP_DecryptInit_ex2(ctx, cipher, ptr::null(), ptr::null(), ptr::null()) } != 1 {
            return Err(last_openssl_error("EVP_DecryptInit_ex2(cipher)"));
        }
        if unsafe { EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, 12, ptr::null_mut()) } != 1 {
            return Err(last_openssl_error("EVP_CTRL_AEAD_SET_IVLEN"));
        }
        if unsafe { EVP_DecryptInit_ex2(ctx, ptr::null(), key.as_ptr(), iv12.as_ptr(), ptr::null()) } != 1 {
            return Err(last_openssl_error("EVP_DecryptInit_ex2(key/iv)"));
        }
        let mut outlen: c_int = 0;
        if !aad.is_empty()
            && unsafe {
                EVP_DecryptUpdate(
                    ctx,
                    ptr::null_mut(),
                    &mut outlen,
                    aad.as_ptr(),
                    aad.len() as c_int,
                )
            } != 1
        {
            return Err(last_openssl_error("EVP_DecryptUpdate(aad)"));
        }
        let mut plaintext = Zeroizing::new(vec![0u8; ciphertext.len() + 16]);
        let mut pt_len: c_int = 0;
        if !ciphertext.is_empty()
            && unsafe {
                EVP_DecryptUpdate(
                    ctx,
                    plaintext.as_mut_ptr(),
                    &mut pt_len,
                    ciphertext.as_ptr(),
                    ciphertext.len() as c_int,
                )
            } != 1
        {
            return Err(last_openssl_error("EVP_DecryptUpdate(ct)"));
        }
        let mut tag_copy = *tag;
        if unsafe {
            EVP_CIPHER_CTX_ctrl(
                ctx,
                EVP_CTRL_AEAD_SET_TAG,
                16,
                tag_copy.as_mut_ptr() as *mut c_void,
            )
        } != 1
        {
            return Err(last_openssl_error("EVP_CTRL_AEAD_SET_TAG"));
        }
        let mut fin_len: c_int = 0;
        if unsafe {
            EVP_DecryptFinal_ex(ctx, plaintext[pt_len as usize..].as_mut_ptr(), &mut fin_len)
        } != 1
        {
            return Err("AEAD authentication tag verification failed".to_string());
        }
        plaintext.truncate((pt_len + fin_len) as usize);
        Ok(plaintext)
    })();

    unsafe {
        EVP_CIPHER_CTX_free(ctx);
        EVP_CIPHER_free(cipher);
    }
    res
}
