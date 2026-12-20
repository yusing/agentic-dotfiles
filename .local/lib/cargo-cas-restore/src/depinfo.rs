use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedDepInfo {
    pub deps: Vec<String>,
    pub env_deps: Vec<(String, Option<String>)>,
}

pub fn parse_dep_info(content: &str) -> ParsedDepInfo {
    let mut deps_set = BTreeSet::new();
    let mut env_deps = Vec::new();
    let mut env_seen = BTreeSet::new();

    let mut logical_lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for raw_line in content.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.starts_with('#') && current.is_empty() {
            logical_lines.push(line.to_string());
            continue;
        }
        if let Some(stripped) = line.strip_suffix('\\') {
            current.push_str(stripped);
            current.push(' ');
        } else {
            current.push_str(line);
            logical_lines.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        logical_lines.push(current);
    }

    for line in logical_lines {
        if let Some(rest) = line.strip_prefix("# env-dep:") {
            let entry = if let Some((k, v)) = rest.split_once('=') {
                (k.to_string(), Some(v.to_string()))
            } else {
                (rest.to_string(), None)
            };
            if env_seen.insert(entry.clone()) {
                env_deps.push(entry);
            }
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(colon_idx) = find_dep_colon(trimmed) {
            let rhs = &trimmed[colon_idx + 1..];
            for token in split_escaped_paths(rhs) {
                if !token.is_empty() {
                    deps_set.insert(token);
                }
            }
        }
    }

    ParsedDepInfo {
        deps: deps_set.into_iter().collect(),
        env_deps,
    }
}

fn find_dep_colon(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == b':'
            && (i + 1 == bytes.len() || bytes[i + 1] == b' ' || bytes[i + 1] == b'\t')
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn split_escaped_paths(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                if let Some(&next) = chars.peek() {
                    if next == ' ' || next == '\\' || next == '#' || next == ':' {
                        cur.push(chars.next().unwrap());
                    } else {
                        cur.push('\\');
                    }
                } else {
                    cur.push('\\');
                }
            }
            ' ' | '\t' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_paths_and_env_deps() {
        let input = "\
/tmp/target/debug/deps/foo-123.d: /ws/src/lib.rs /ws/src/with\\ space.rs
/ws/src/lib.rs:
# env-dep:OUT_DIR=/tmp/target/debug/build/foo/out
# env-dep:OPTIONAL_UNSET
";
        let parsed = parse_dep_info(input);
        assert_eq!(
            parsed.deps,
            vec!["/ws/src/lib.rs", "/ws/src/with space.rs"]
        );
        assert_eq!(
            parsed.env_deps,
            vec![
                ("OUT_DIR".to_string(), Some("/tmp/target/debug/build/foo/out".to_string())),
                ("OPTIONAL_UNSET".to_string(), None),
            ]
        );
    }
}
