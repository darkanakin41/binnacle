//! Traefik IngressRoutes: the hosts and paths their match rules name, as list cells and in the detail.
use kube::core::ApiResource;
use serde_json::{Value, json};

pub const GROUP: &str = "traefik.io";
/// The columns an IngressRoute list gets after its own: the hosts and paths of its routes, and its TLS.
pub const HOSTS: &str = "Hosts";
pub const PATHS: &str = "Paths";
pub const TLS: &str = "TLS";

pub fn is_ingress_route(resource: &ApiResource) -> bool {
    resource.group == GROUP && resource.kind == "IngressRoute"
}

/// The hosts and paths a match rule names. A path is `/x` for `Path` and `/x*` for `PathPrefix`.
#[derive(Debug, Default, PartialEq, serde::Serialize)]
pub struct Matched {
    pub hosts: Vec<String>,
    pub paths: Vec<String>,
}

/// The hosts and paths of a rule made only of `Host`, `Path` and `PathPrefix`, joined by `&&` and `||` and grouped by
/// parentheses; None for any other rule, such as one with `!`, `Header` or `HostRegexp`, which the detail shows raw.
/// The lists flatten `||`, so the rule always shows beside them.
pub fn parse_rule(rule: &str) -> Option<Matched> {
    let mut parser = Parser {
        rest: rule,
        matched: Matched::default(),
    };
    parser.expression()?;
    parser.rest.trim().is_empty().then_some(parser.matched)
}

struct Parser<'a> {
    rest: &'a str,
    matched: Matched,
}

impl Parser<'_> {
    fn eat(&mut self, token: &str) -> bool {
        self.rest = self.rest.trim_start();
        match self.rest.strip_prefix(token) {
            Some(rest) => {
                self.rest = rest;
                true
            }
            None => false,
        }
    }

    fn expression(&mut self) -> Option<()> {
        self.operand()?;
        while self.eat("&&") || self.eat("||") {
            self.operand()?;
        }
        Some(())
    }

    fn operand(&mut self) -> Option<()> {
        if self.eat("(") {
            self.expression()?;
            return self.eat(")").then_some(());
        }
        let end = self.rest.find(|c: char| !c.is_ascii_alphabetic())?;
        let (name, rest) = self.rest.split_at(end);
        self.rest = rest;
        let suffix = match name {
            "Host" | "Path" => "",
            "PathPrefix" => "*",
            _ => return None,
        };
        if !self.eat("(") {
            return None;
        }
        // Traefik v2 takes several values in one matcher, as `Host(`a`, `b`)`.
        loop {
            self.rest = self.rest.trim_start();
            let quote = self
                .rest
                .chars()
                .next()
                .filter(|c| matches!(c, '`' | '"'))?;
            let (value, rest) = self.rest[1..].split_once(quote)?;
            let value = format!("{value}{suffix}");
            if name == "Host" {
                self.matched.hosts.push(value);
            } else {
                self.matched.paths.push(value);
            }
            self.rest = rest;
            if self.eat(")") {
                return Some(());
            }
            if !self.eat(",") {
                return None;
            }
        }
    }
}

/// The parsed rule of each route of an IngressRoute, in order; None for a rule `parse_rule` does not read.
pub fn routes(ingress_route: &Value) -> Vec<Option<Matched>> {
    items(&ingress_route["spec"]["routes"])
        .map(|route| parse_rule(route["match"].as_str().unwrap_or_default()))
        .collect()
}

/// Adds the Hosts, Paths and TLS cells to a Table of IngressRoutes read with their object (`includeObject=Object`), as
/// the CRD prints none. Hosts and paths join those of every route whose rule parses; TLS names the Secret or the
/// certificate resolver.
pub(crate) fn add_routing(table: &mut Value) {
    if let Some(columns) = table["columnDefinitions"].as_array_mut()
        && !columns.is_empty()
    {
        for name in [HOSTS, PATHS, TLS] {
            columns.push(json!({ "name": name, "type": "string", "format": "", "priority": 0 }));
        }
    }
    for row in table["rows"].as_array_mut().into_iter().flatten() {
        let object = &row["object"];
        let (mut hosts, mut paths) = (Vec::new(), Vec::new());
        for matched in routes(object).into_iter().flatten() {
            hosts.extend(matched.hosts);
            paths.extend(matched.paths);
        }
        for list in [&mut hosts, &mut paths] {
            let mut seen = std::collections::HashSet::new();
            list.retain(|value| seen.insert(value.clone()));
        }
        let tls = &object["spec"]["tls"];
        let tls = match (tls["secretName"].as_str(), tls["certResolver"].as_str()) {
            (Some(secret), _) => secret.to_owned(),
            (None, Some(resolver)) => format!("resolver {resolver}"),
            _ if tls.is_object() => "Yes".to_owned(),
            _ => String::new(),
        };
        let cells = [hosts.join(", "), paths.join(", "), tls];
        if let Some(row_cells) = row["cells"].as_array_mut() {
            row_cells.extend(cells.map(Value::from));
        }
    }
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matched(hosts: &[&str], paths: &[&str]) -> Option<Matched> {
        Some(Matched {
            hosts: hosts.iter().map(|&host| host.into()).collect(),
            paths: paths.iter().map(|&path| path.into()).collect(),
        })
    }

    #[test]
    fn reads_the_hosts_and_paths_of_a_rule() {
        assert_eq!(parse_rule("Host(`a.dev`)"), matched(&["a.dev"], &[]));
        assert_eq!(
            parse_rule("Host(`a.dev`) && PathPrefix(`/api`)"),
            matched(&["a.dev"], &["/api*"])
        );
        assert_eq!(
            parse_rule("(Host(`a.dev`) || Host(\"b.dev\")) && (Path(`/`) || PathPrefix(`/x`))"),
            matched(&["a.dev", "b.dev"], &["/", "/x*"])
        );
        assert_eq!(
            parse_rule("Host(`a.dev`, `b.dev`)"),
            matched(&["a.dev", "b.dev"], &[])
        );
        assert_eq!(parse_rule("  Path(`/a b`)  "), matched(&[], &["/a b"]));
    }

    #[test]
    fn leaves_any_other_rule_raw() {
        for rule in [
            "",
            "Host(`a.dev`) && Header(`X`, `y`)",
            "!Host(`a.dev`)",
            "HostRegexp(`.+`)",
            "Host(`a.dev`",
            "Host(`a.dev`) &&",
            "Host(a.dev)",
            "(Host(`a.dev`)",
            "Host(`a.dev`) Path(`/`)",
        ] {
            assert_eq!(parse_rule(rule), None, "{rule}");
        }
    }

    #[test]
    fn adds_the_hosts_paths_and_tls_cells() {
        let route = |rule: &str| json!({ "match": rule });
        let mut table = json!({
            "columnDefinitions": [{ "name": "Name", "type": "string" }],
            "rows": [
                { "cells": ["a"], "object": { "spec": {
                    "routes": [route("Host(`a.dev`) && PathPrefix(`/api`)"), route("Host(`a.dev`)"), route("Header(`X`, `y`)")],
                    "tls": { "secretName": "a-tls" },
                } } },
                { "cells": ["b"], "object": { "spec": { "routes": [route("Path(`/`)")], "tls": { "certResolver": "le" } } } },
                { "cells": ["c"], "object": { "spec": { "tls": {} } } },
                { "cells": ["d"], "object": {} },
            ]
        });
        add_routing(&mut table);
        let names: Vec<_> = table["columnDefinitions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| column["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Name", HOSTS, PATHS, TLS]);
        let cells: Vec<_> = table["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["cells"].clone())
            .collect();
        assert_eq!(
            cells,
            [
                json!(["a", "a.dev", "/api*", "a-tls"]),
                json!(["b", "", "/", "resolver le"]),
                json!(["c", "", "", "Yes"]),
                json!(["d", "", "", ""]),
            ]
        );
    }
}
