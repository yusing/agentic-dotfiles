use std::io;

pub const MANIFEST_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputEntry {
    pub path: String,
    pub sha256: String,
    pub executable: bool,
    pub is_dep_info: bool,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manifest {
    pub version: u32,
    pub created_secs: u64,
    pub compile_ms: u64,
    pub crate_name: String,
    pub dep_files: Vec<(String, String)>,
    pub env_deps: Vec<(String, Option<String>)>,
    pub outputs: Vec<OutputEntry>,
    pub stdout_norm: String,
    pub stderr_norm: String,
}

impl Manifest {
    pub fn serialize(&self) -> String {
        let mut out = String::new();
        out.push_str(&format!("V\t{}\n", self.version));
        out.push_str(&format!("T\t{}\n", self.created_secs));
        if self.compile_ms > 0 {
            out.push_str(&format!("M\t{}\n", self.compile_ms));
        }
        out.push_str(&format!("C\t{}\n", escape_field(&self.crate_name)));
        for (path, hash) in &self.dep_files {
            out.push_str(&format!("D\t{}\t{}\n", escape_field(path), hash));
        }
        for (k, v) in &self.env_deps {
            match v {
                Some(val) => out.push_str(&format!("E\t{}\t1\t{}\n", escape_field(k), escape_field(val))),
                None => out.push_str(&format!("E\t{}\t0\t\n", escape_field(k))),
            }
        }
        for o in &self.outputs {
            out.push_str(&format!(
                "O\t{}\t{}\t{}\t{}\t{}\n",
                escape_field(&o.path),
                o.sha256,
                if o.executable { 1 } else { 0 },
                if o.is_dep_info { 1 } else { 0 },
                o.size
            ));
        }
        out.push_str(&format!("OUT\t{}\n", escape_field(&self.stdout_norm)));
        out.push_str(&format!("ERR\t{}\n", escape_field(&self.stderr_norm)));
        out
    }

    pub fn deserialize(text: &str) -> io::Result<Self> {
        let mut version = 0u32;
        let mut created_secs = 0u64;
        let mut compile_ms = 0u64;
        let mut crate_name = String::new();
        let mut dep_files = Vec::new();
        let mut env_deps = Vec::new();
        let mut outputs = Vec::new();
        let mut stdout_norm = String::new();
        let mut stderr_norm = String::new();

        for line in text.lines() {
            if line.is_empty() {
                continue;
            }
            let parts: Vec<&str> = line.split('\t').collect();
            match parts[0] {
                "V" if parts.len() == 2 => {
                    version = parts[1].parse().map_err(|_| bad_manifest("version"))?;
                }
                "T" if parts.len() == 2 => {
                    created_secs = parts[1].parse().map_err(|_| bad_manifest("timestamp"))?;
                }
                "M" if parts.len() == 2 => {
                    compile_ms = parts[1].parse().map_err(|_| bad_manifest("compile_ms"))?;
                }
                "C" if parts.len() == 2 => {
                    crate_name = unescape_field(parts[1])?;
                }
                "D" if parts.len() == 3 => {
                    dep_files.push((unescape_field(parts[1])?, parts[2].to_string()));
                }
                "E" if parts.len() == 4 => {
                    let k = unescape_field(parts[1])?;
                    let val = if parts[2] == "1" {
                        Some(unescape_field(parts[3])?)
                    } else {
                        None
                    };
                    env_deps.push((k, val));
                }
                "O" if parts.len() == 6 => {
                    outputs.push(OutputEntry {
                        path: unescape_field(parts[1])?,
                        sha256: parts[2].to_string(),
                        executable: parts[3] == "1",
                        is_dep_info: parts[4] == "1",
                        size: parts[5].parse().map_err(|_| bad_manifest("size"))?,
                    });
                }
                "OUT" if parts.len() == 2 => {
                    stdout_norm = unescape_field(parts[1])?;
                }
                "ERR" if parts.len() == 2 => {
                    stderr_norm = unescape_field(parts[1])?;
                }
                _ => return Err(bad_manifest("unknown line")),
            }
        }

        if version != MANIFEST_VERSION {
            return Err(bad_manifest("unsupported version"));
        }

        Ok(Self {
            version,
            created_secs,
            compile_ms,
            crate_name,
            dep_files,
            env_deps,
            outputs,
            stdout_norm,
            stderr_norm,
        })
    }
}

fn bad_manifest(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("invalid manifest: {msg}"))
}

pub fn escape_field(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(c),
        }
    }
    out
}

pub fn unescape_field(s: &str) -> io::Result<String> {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('\\') => out.push('\\'),
                Some('t') => out.push('\t'),
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                _ => return Err(bad_manifest("bad escape")),
            }
        } else {
            out.push(c);
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactMsg {
    pub path: String,
    pub emit: String,
}

/// Parse rustc `--json=artifacts` lines from stderr.
pub fn parse_artifact_messages(stderr: &str) -> Vec<ArtifactMsg> {
    let mut out = Vec::new();
    for line in stderr.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') || !trimmed.contains("\"artifact\"") {
            continue;
        }
        if extract_json_string(trimmed, "$message_type").as_deref() != Some("artifact") {
            continue;
        }
        if let (Some(path), Some(emit)) = (
            extract_json_string(trimmed, "artifact"),
            extract_json_string(trimmed, "emit"),
        ) {
            out.push(ArtifactMsg { path, emit });
        }
    }
    out
}

pub fn extract_json_string(json: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":");
    let idx = json.find(&needle)?;
    let rest = json[idx + needle.len()..].trim_start();
    if !rest.starts_with('"') {
        return None;
    }
    let mut chars = rest[1..].chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => match chars.next()? {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                '/' => out.push('/'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                'u' => {
                    let mut hex = String::with_capacity(4);
                    for _ in 0..4 {
                        hex.push(chars.next()?);
                    }
                    let code = u32::from_str_radix(&hex, 16).ok()?;
                    if let Some(ch) = char::from_u32(code) {
                        out.push(ch);
                    }
                }
                other => out.push(other),
            },
            _ => out.push(c),
        }
    }
    None
}

pub fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_manifest() {
        let m = Manifest {
            version: MANIFEST_VERSION,
            created_secs: 1_700_000_000,
            compile_ms: 1234,
            crate_name: "demo".to_string(),
            dep_files: vec![("<WORKSPACE_ROOT>/src/lib.rs".to_string(), "abc".to_string())],
            env_deps: vec![
                ("OUT_DIR".to_string(), Some("<OUT_DIR>".to_string())),
                ("UNSET_VAR".to_string(), None),
            ],
            outputs: vec![OutputEntry {
                path: "<TARGET_ROOT>/debug/deps/libdemo.rlib".to_string(),
                sha256: "def".to_string(),
                executable: false,
                is_dep_info: false,
                size: 42,
            }],
            stdout_norm: "line1\nline2".to_string(),
            stderr_norm: "{\"$message_type\":\"artifact\"}\n".to_string(),
        };
        let raw = m.serialize();
        let parsed = Manifest::deserialize(&raw).unwrap();
        assert_eq!(m, parsed);
    }

    #[test]
    fn parses_rustc_artifact_json() {
        let stderr = concat!(
            "{\"$message_type\":\"artifact\",\"artifact\":\"/t/debug/deps/libfoo.d\",\"emit\":\"dep-info\"}\n",
            "{\"$message_type\":\"artifact\",\"artifact\":\"/t/debug/deps/libfoo.rlib\",\"emit\":\"link\"}\n"
        );
        let msgs = parse_artifact_messages(stderr);
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].emit, "dep-info");
        assert_eq!(msgs[1].path, "/t/debug/deps/libfoo.rlib");
    }
}
