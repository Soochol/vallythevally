use roxmltree::{Document, Node};

pub const MAX_LOGO_BYTES: usize = 64 * 1024;

const SVG_NAMESPACE: &str = "http://www.w3.org/2000/svg";
const DRAWING_ELEMENTS: [&str; 25] = [
    "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "defs", "clipPath", "mask", "linearGradient", "radialGradient", "stop", "use", "symbol", "title", "desc", "image",
    "pattern", "filter", "style", "text", "tspan",
];
const EMBEDDED_IMAGE_PREFIXES: [&str; 3] = ["data:image/png;", "data:image/jpeg;", "data:image/webp;"];

pub fn checked_svg(bytes: &[u8]) -> Result<&str, String> {
    if bytes.len() > MAX_LOGO_BYTES {
        return Err(format!("{MAX_LOGO_BYTES}바이트를 넘습니다"));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "UTF-8이 아닙니다".to_owned())?;
    let document = Document::parse(text).map_err(|error| format!("XML로 읽을 수 없습니다: {error}"))?;
    if document.root_element().tag_name().name() != "svg" {
        return Err("뿌리 요소가 svg가 아닙니다".to_owned());
    }
    document.descendants().try_for_each(check_node)?;
    Ok(text)
}

fn check_node(node: Node<'_, '_>) -> Result<(), String> {
    if node.is_pi() {
        return Err("처리 명령이 있습니다".to_owned());
    }
    if !node.is_element() {
        return Ok(());
    }
    let tag = node.tag_name();
    let name = tag.name();
    if tag.namespace() != Some(SVG_NAMESPACE) || !is_drawing_element(name) {
        return Err(format!("허용하지 않는 요소가 있습니다: {name}"));
    }
    if name == "style" {
        let css: String = node.descendants().filter_map(|child| child.text()).collect();
        check_css(&css)?;
    }
    node.attributes().try_for_each(|attribute| check_attribute(attribute.name(), attribute.value()))
}

fn is_drawing_element(name: &str) -> bool {
    DRAWING_ELEMENTS.contains(&name) || (name.starts_with("fe") && name != "feImage")
}

fn check_attribute(name: &str, value: &str) -> Result<(), String> {
    if name.to_ascii_lowercase().starts_with("on") {
        return Err(format!("이벤트 속성이 있습니다: {name}"));
    }
    if name == "href" {
        let target = value.trim();
        let embedded = EMBEDDED_IMAGE_PREFIXES.iter().any(|prefix| target.starts_with(prefix));
        return if target.starts_with('#') || embedded { Ok(()) } else { Err("바깥 자료를 참조합니다".to_owned()) };
    }
    check_css(value)
}

fn check_css(css: &str) -> Result<(), String> {
    let lowered = css.to_ascii_lowercase();
    if lowered.contains('\\') || lowered.contains("@import") {
        return Err("허용하지 않는 스타일이 있습니다".to_owned());
    }
    let points_inside = lowered.split("url(").skip(1).all(|rest| rest.trim_start_matches([' ', '"', '\'']).starts_with('#'));
    if points_inside { Ok(()) } else { Err("바깥 자료를 참조합니다".to_owned()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svg(inside: &str) -> String {
        format!(r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 40 40">{inside}</svg>"#)
    }

    #[test]
    fn a_drawing_that_only_points_inside_itself_is_accepted() {
        for inside in [
            r##"<circle cx="20" cy="20" r="20" fill="#1428A0"/><g clip-path="url(#clip0)"><path d="M0 0h1"/></g><defs><clipPath id="clip0"><rect width="40" height="40"/></clipPath></defs>"##,
            r##"<defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs><use xlink:href="#a"/>"##,
            r#"<image href="data:image/png;base64,AAAA"/>"#,
            "<style>.a{fill:url(#a)}</style>",
        ] {
            let text = svg(inside);
            assert_eq!(checked_svg(text.as_bytes()), Ok(text.as_str()));
        }
    }

    #[test]
    fn scripts_handlers_and_outside_references_are_refused() {
        for inside in [
            "<script>alert(1)</script>",
            "<foreignObject/>",
            r#"<path onload="alert(1)"/>"#,
            r#"<image href="https://example.com/a.png"/>"#,
            r#"<image xlink:href="//example.com/a.png"/>"#,
            r#"<image href="data:image/svg+xml;base64,AAAA"/>"#,
            r#"<a href="javascript:alert(1)"/>"#,
            r#"<rect fill="url(https://example.com/a)"/>"#,
            "<style>@import 'https://example.com/a.css';</style>",
            r"<style>.a{fill:\75rl(https://example.com/a)}</style>",
            r#"<animate attributeName="href"/>"#,
            r#"<p xmlns="http://www.w3.org/1999/xhtml"/>"#,
            "<?xml-stylesheet href='https://example.com/a.css'?>",
        ] {
            assert!(checked_svg(svg(inside).as_bytes()).is_err(), "{inside}");
        }
    }

    #[test]
    fn anything_that_is_not_a_small_svg_is_refused() {
        assert!(checked_svg(b"<html></html>").is_err());
        assert!(checked_svg(b"\xff\xfe").is_err());
        assert!(checked_svg(br#"<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>"#).is_err());
        assert!(checked_svg(svg(&" ".repeat(MAX_LOGO_BYTES)).as_bytes()).is_err());
    }
}
