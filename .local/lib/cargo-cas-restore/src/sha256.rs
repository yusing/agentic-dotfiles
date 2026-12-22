use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    pub fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let block: [u8; 64] = data[..64].try_into().unwrap();
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn update_str(&mut self, s: &str) {
        self.update(s.as_bytes());
        self.update(&[0u8]);
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    pub fn finalize_hex(self) -> String {
        to_hex(&self.finalize())
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

pub fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub fn hash_bytes(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize_hex()
}

pub fn hash_file_raw(path: &Path) -> io::Result<([u8; 32], u64)> {
    let mut file = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        total += n as u64;
    }
    Ok((h.finalize(), total))
}

pub fn hash_file(path: &Path) -> io::Result<(String, u64)> {
    let (digest, total) = hash_file_raw(path)?;
    Ok((to_hex(&digest), total))
}

pub fn from_hex32(hex: &str) -> Option<[u8; 32]> {
    let b = hex.as_bytes();
    if b.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for i in 0..32 {
        let hi = hex_nibble(b[i * 2])?;
        let lo = hex_nibble(b[i * 2 + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn hex_nibble(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

const STAT_CACHE_SLOTS: usize = 131_072;
const STAT_CACHE_SLOT_SIZE: usize = 72;

pub struct StatHashCache {
    #[cfg(unix)]
    file: Option<File>,
    hits: AtomicU64,
    misses: AtomicU64,
    bypasses: AtomicU64,
}

impl StatHashCache {
    pub fn open(cas_dir: &Path) -> Self {
        #[cfg(unix)]
        {
            let _ = fs::create_dir_all(cas_dir);
            let path = cas_dir.join("stat-cache.v1");
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(path)
                .ok();
            Self {
                file,
                hits: AtomicU64::new(0),
                misses: AtomicU64::new(0),
                bypasses: AtomicU64::new(0),
            }
        }
        #[cfg(not(unix))]
        {
            let _ = cas_dir;
            Self {
                hits: AtomicU64::new(0),
                misses: AtomicU64::new(0),
                bypasses: AtomicU64::new(0),
            }
        }
    }

    pub fn stats(&self) -> (u64, u64, u64) {
        (
            self.hits.load(Ordering::Relaxed),
            self.misses.load(Ordering::Relaxed),
            self.bypasses.load(Ordering::Relaxed),
        )
    }

    pub fn hash_file(&self, path: &Path, allow_recent: bool) -> io::Result<(String, u64)> {
        #[cfg(unix)]
        {
            if let Some(ref f) = self.file {
                use std::os::unix::fs::{FileExt, MetadataExt};
                if let Ok(meta) = fs::metadata(path) {
                    let dev = meta.dev();
                    let ino = meta.ino();
                    let size = meta.size();
                    let mtime_sec = meta.mtime();
                    let mtime_nsec = meta.mtime_nsec() as u32;
                    let can_cache = allow_recent || {
                        let now_sec = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(i64::MAX);
                        mtime_sec < now_sec
                    };
                    if can_cache {
                        let offset = slot_offset(dev, ino);
                        let mut buf = [0u8; STAT_CACHE_SLOT_SIZE];
                        if f.read_at(&mut buf, offset).ok() == Some(STAT_CACHE_SLOT_SIZE) {
                            if let Some(digest) = decode_slot(&buf, dev, ino, size, mtime_sec, mtime_nsec) {
                                self.hits.fetch_add(1, Ordering::Relaxed);
                                return Ok((to_hex(&digest), size));
                            }
                        }
                        self.misses.fetch_add(1, Ordering::Relaxed);
                        let (digest, total) = hash_file_raw(path)?;
                        if total == size {
                            let enc = encode_slot(dev, ino, size, mtime_sec, mtime_nsec, &digest);
                            let _ = f.write_at(&enc, offset);
                        }
                        return Ok((to_hex(&digest), total));
                    }
                    self.bypasses.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = allow_recent;
        }
        hash_file(path)
    }

    pub fn record_hex(&self, path: &Path, sha256_hex: &str) {
        #[cfg(unix)]
        {
            let Some(ref f) = self.file else { return };
            let Some(digest) = from_hex32(sha256_hex) else { return };
            use std::os::unix::fs::{FileExt, MetadataExt};
            if let Ok(meta) = fs::metadata(path) {
                let dev = meta.dev();
                let ino = meta.ino();
                let enc = encode_slot(
                    dev,
                    ino,
                    meta.size(),
                    meta.mtime(),
                    meta.mtime_nsec() as u32,
                    &digest,
                );
                let _ = f.write_at(&enc, slot_offset(dev, ino));
            }
        }
        #[cfg(not(unix))]
        {
            let _ = (path, sha256_hex);
        }
    }
}

pub fn inspect_stat_cache(cas_dir: &Path) -> Option<(u64, usize, usize)> {
    #[cfg(unix)]
    {
        let path = cas_dir.join("stat-cache.v1");
        let meta = fs::metadata(&path).ok()?;
        let data = fs::read(&path).ok()?;
        let mut used = 0usize;
        for chunk in data.chunks_exact(STAT_CACHE_SLOT_SIZE) {
            let slot: &[u8; STAT_CACHE_SLOT_SIZE] = chunk.try_into().ok()?;
            let stored_cksum = u32::from_le_bytes(slot[36..40].try_into().ok()?);
            if stored_cksum != 0 && stored_cksum == slot_checksum(slot) {
                used += 1;
            }
        }
        Some((meta.len(), used, STAT_CACHE_SLOTS))
    }
    #[cfg(not(unix))]
    {
        let _ = cas_dir;
        None
    }
}

#[cfg(unix)]
fn slot_offset(dev: u64, ino: u64) -> u64 {
    let mut z = dev.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ ino.rotate_left(17);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^= z >> 31;
    ((z as usize) & (STAT_CACHE_SLOTS - 1)) as u64 * (STAT_CACHE_SLOT_SIZE as u64)
}

#[cfg(unix)]
fn slot_checksum(buf: &[u8; STAT_CACHE_SLOT_SIZE]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &b in &buf[0..36] {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    for &b in &buf[40..72] {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    if h == 0 { 1 } else { h }
}

#[cfg(unix)]
fn encode_slot(
    dev: u64,
    ino: u64,
    size: u64,
    mtime_sec: i64,
    mtime_nsec: u32,
    digest: &[u8; 32],
) -> [u8; STAT_CACHE_SLOT_SIZE] {
    let mut buf = [0u8; STAT_CACHE_SLOT_SIZE];
    buf[0..8].copy_from_slice(&dev.to_le_bytes());
    buf[8..16].copy_from_slice(&ino.to_le_bytes());
    buf[16..24].copy_from_slice(&size.to_le_bytes());
    buf[24..32].copy_from_slice(&mtime_sec.to_le_bytes());
    buf[32..36].copy_from_slice(&mtime_nsec.to_le_bytes());
    buf[40..72].copy_from_slice(digest);
    let cksum = slot_checksum(&buf);
    buf[36..40].copy_from_slice(&cksum.to_le_bytes());
    buf
}

#[cfg(unix)]
fn decode_slot(
    buf: &[u8; STAT_CACHE_SLOT_SIZE],
    dev: u64,
    ino: u64,
    size: u64,
    mtime_sec: i64,
    mtime_nsec: u32,
) -> Option<[u8; 32]> {
    let stored_cksum = u32::from_le_bytes(buf[36..40].try_into().ok()?);
    if stored_cksum == 0 || stored_cksum != slot_checksum(buf) {
        return None;
    }
    if u64::from_le_bytes(buf[0..8].try_into().ok()?) != dev
        || u64::from_le_bytes(buf[8..16].try_into().ok()?) != ino
        || u64::from_le_bytes(buf[16..24].try_into().ok()?) != size
        || i64::from_le_bytes(buf[24..32].try_into().ok()?) != mtime_sec
        || u32::from_le_bytes(buf[32..36].try_into().ok()?) != mtime_nsec
    {
        return None;
    }
    let mut digest = [0u8; 32];
    digest.copy_from_slice(&buf[40..72]);
    Some(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nist_vectors() {
        assert_eq!(
            hash_bytes(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hash_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hash_bytes(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn stat_cache_roundtrip() {
        let dir = std::env::temp_dir().join(format!("cas-stat-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let fpath = dir.join("sample.bin");
        fs::write(&fpath, b"hello stat cache").unwrap();

        let cache = StatHashCache::open(&dir);
        let (h1, sz1) = cache.hash_file(&fpath, true).unwrap();
        let (h2, sz2) = cache.hash_file(&fpath, true).unwrap();
        assert_eq!(h1, h2);
        assert_eq!(sz1, sz2);
        assert_eq!(h1, hash_bytes(b"hello stat cache"));
        let (_, used, total) = inspect_stat_cache(&dir).unwrap();
        assert_eq!(used, 1);
        assert_eq!(total, STAT_CACHE_SLOTS);
        let _ = fs::remove_dir_all(&dir);
    }
}
