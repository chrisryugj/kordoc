//! kordoc 어댑터용 문서 — 쪽마다 사건열(f64 배열)과 문자열 표(\u{1} 구분), 글꼴·그림·렌더·정보 사전·링크 주석
use hayro_interpret::font::GlyphRun;
use hayro_interpret::hayro_cmap::{load_embedded, BfString, CMap, CidFamily};
use hayro_interpret::kurbo::{Affine, BezPath, PathEl, Point, Rect, Shape};
use hayro_interpret::{
    interpret, interpret_page, BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image,
    ImageDrawProps, InterpreterCache, InterpreterSettings, SoftMask,
};
use crate::shadow::{fast_bbox, path_as_rect, ClipShape, Cut, Item, MaskRec, Shadow, Work, RUN_FILL, RUN_INVISIBLE, RUN_STROKE};
use hayro_syntax::content::{TypedIter, UntypedIter};
use hayro_syntax::object::stream::decode_limit_hits;
use hayro_syntax::page::Page;
use std::rc::Rc;
use hayro_syntax::Pdf;
use hayro_syntax::object::{Array, Dict, Name, Number, Object, ObjectIdentifier, Stream};
use std::collections::HashMap;
use std::mem::ManuallyDrop;

/// 글꼴 정보(JSON)와 TrueType 글꼴 파일 — 문서 전체에서 글꼴 사전 객체마다 한 번
pub struct FontEntry { pub info: String, pub file_oid: Option<ObjectIdentifier>, pub inline_file: Vec<u8> }
/// 디코딩한 작은 그림 — pdfjs ImageKind(2 RGB, 3 RGBA)와 화소
pub struct ImageEntry { pub width: u32, pub height: u32, pub kind: u8, pub data: Vec<u8> }
/// 디코딩하지 않고 낸 그림 지문 — 디코딩했을 때의 크기와 원본 바이트·색·필터 사전의 128비트 해시(중복 판정에만 쓴다)
#[derive(Clone, Copy)]
pub struct ImageDigest { pub width: u32, pub height: u32, pub hash_lo: u64, pub hash_hi: u64 }

struct Digest128 { a: u64, b: u64 }

impl Digest128 {
    fn new() -> Self { Self { a: 0xcbf29ce484222325, b: 0x84222325cbf29ce4 } }
    fn byte(&mut self, v: u8) {
        self.a = (self.a ^ v as u64).wrapping_mul(0x100000001b3);
        self.b = (self.b ^ (v as u64).wrapping_add(0x9e)).wrapping_mul(0x100000001b3).rotate_left(7);
    }
    fn update(&mut self, data: &[u8]) {
        self.u64(data.len() as u64);
        let mut chunks = data.chunks_exact(8);
        for c in &mut chunks {
            let w = u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
            self.a = (self.a ^ w).wrapping_mul(0x100000001b3);
            self.b = (self.b ^ w.rotate_left(31)).wrapping_mul(0x9e3779b97f4a7c15).rotate_left(13);
        }
        for &v in chunks.remainder() { self.byte(v); }
    }
    fn u32(&mut self, v: u32) { self.update(&v.to_le_bytes()); }
    fn u64(&mut self, v: u64) {
        self.a = (self.a ^ v).wrapping_mul(0x100000001b3);
        self.b = (self.b ^ v.rotate_left(29)).wrapping_mul(0x9e3779b97f4a7c15).rotate_left(11);
    }
}

fn hash_dict_key(h: &mut Digest128, d: &Dict<'_>, key: &[u8]) {
    h.update(key);
    match d.get::<Object<'_>>(key) {
        Some(Object::Name(n)) => { h.byte(1); h.update(n.as_ref()); }
        Some(Object::Number(n)) => { h.byte(2); h.update(&n.as_f64().to_le_bytes()); }
        Some(Object::Boolean(b)) => { h.byte(3); h.byte(b as u8); }
        Some(Object::Array(a)) => {
            h.byte(4);
            for o in a.iter::<Object<'_>>() {
                match o {
                    Object::Name(n) => { h.byte(1); h.update(n.as_ref()); }
                    Object::Number(n) => { h.byte(2); h.update(&n.as_f64().to_le_bytes()); }
                    Object::Stream(s) => { h.byte(5); h.update(&s.raw_data()); }
                    Object::String(s) => { h.byte(6); h.update(s.as_bytes()); }
                    _ => h.byte(7),
                }
            }
        }
        Some(Object::Stream(s)) => { h.byte(5); h.update(&s.raw_data()); }
        Some(_) => h.byte(8),
        None => h.byte(0),
    }
}

/// 그림과 함께 디코딩하는 마스크 — hayro 처럼 /SMask 가 먼저, 없으면 스트림 /Mask(색 열쇠 배열은 스트림이 아니다)
fn mask_stream<'a>(dict: &Dict<'a>) -> Option<Stream<'a>> { dict.get::<Stream<'_>>(b"SMask").or_else(|| dict.get::<Stream<'_>>(b"Mask")) }

/// 그림 스트림의 지문. 크기 상한은 decode_raster 와 같은 조건으로 거른다(거기서 못 내는 그림은 여기서도 None).
/// 바이트만 보므로 깨진 그림인지는 모르고, 화소가 같아도 압축이 다르면 다른 지문이다
fn stream_image_digest(stream: &Stream<'_>, iw: u32, ih: u32) -> Option<ImageDigest> {
    if iw == 0 || ih == 0 || (iw as f64) * (ih as f64) > 36_000_000.0 { return None }
    let dict = stream.dict();
    // /Mask 를 빼면 마스크만 다른 두 그림(예산서 270쪽의 글자 조각 그림)이 같은 그림이 된다
    let smask = mask_stream(dict);
    let (w, h, mw_out, mh_out) = match &smask {
        Some(sm) => {
            let mw = sm.dict().get::<f64>(b"Width").unwrap_or(0.0);
            let mh = sm.dict().get::<f64>(b"Height").unwrap_or(0.0);
            if mw * mh > 36_000_000.0 { return None }
            if mw > 0.0 && mh > 0.0 {
                let (mwu, mhu) = (mw as u32, mh as u32);
                let (ow, oh) = (iw.max(mwu), ih.max(mhu));
                if (ow as f64) * (oh as f64) > 36_000_000.0
                    || ow as u64 * oh as u64 > 4 * (iw as u64 * ih as u64 + mwu as u64 * mhu as u64)
                {
                    return None
                }
                (ow, oh, mwu, mhu)
            } else {
                (iw, ih, 0, 0)
            }
        }
        None => (iw, ih, 0, 0),
    };
    let mut d = Digest128::new();
    d.u32(w); d.u32(h); d.u32(iw); d.u32(ih); d.u32(mw_out); d.u32(mh_out);
    for key in [b"BitsPerComponent".as_ref(), b"ColorSpace", b"Filter", b"Decode", b"DecodeParms", b"ImageMask", b"SMaskInData"] {
        hash_dict_key(&mut d, dict, key);
    }
    if let Some(a) = dict.get::<Array<'_>>(b"Mask") { for n in a.iter::<f64>() { d.u64(n.to_bits()) } }
    d.update(&stream.raw_data());
    if let Some(sm) = &smask {
        for key in [b"BitsPerComponent".as_ref(), b"Filter", b"Decode", b"DecodeParms", b"Matte"] {
            hash_dict_key(&mut d, sm.dict(), key);
        }
        d.update(&sm.raw_data());
    }
    Some(ImageDigest { width: w, height: h, hash_lo: d.a, hash_hi: d.b })
}

fn json_str(v: &str) -> String {
    let mut o = String::from("\"");
    for c in v.chars() { match c { '"' => o.push_str("\\\""), '\\' => o.push_str("\\\\"), c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)), c => o.push(c) } }
    o.push('"'); o
}

fn font_entry(fd: &Dict<'_>) -> FontEntry {
    let name_of = |d: &Dict<'_>, k: &[u8]| d.get::<Name<'_>>(k).map(|n| n.as_str().to_string()).unwrap_or_default();
    let subtype = name_of(fd, b"Subtype");
    let base = name_of(fd, b"BaseFont");
    let composite = subtype == "Type0";
    // /Differences — 코드 → 글리프 이름
    let mut diffs: Vec<(u32, String)> = Vec::new();
    if let Some(enc) = fd.get::<Dict<'_>>(b"Encoding") {
        if let Some(arr) = enc.get::<Array<'_>>(b"Differences") {
            let mut code = 0u32;
            for o in arr.iter::<Object<'_>>() {
                match o { Object::Number(n) => code = n.as_f64() as u32, Object::Name(n) => { diffs.push((code, n.as_str().to_string())); code += 1 } _ => {} }
            }
        }
    }
    let desc_font = if composite { fd.get::<Array<'_>>(b"DescendantFonts").and_then(|a| a.iter::<Dict<'_>>().next()) } else { Some(fd.clone()) };
    // ToUnicode 표 — 코드 공간을 훑어 있는 것만
    let mut tu: Vec<(u32, String)> = Vec::new();
    let fill = |tu: &mut Vec<(u32, String)>, cmap: &CMap, max: u32| for code in 0..=max {
        match cmap.lookup_bf_string(code) {
            Some(BfString::Char(c)) => tu.push((code, c.to_string())),
            Some(BfString::String(s)) => tu.push((code, s)),
            None => {}
        }
    };
    if let Some(cmap) = fd.get::<Stream<'_>>(b"ToUnicode").and_then(|s| s.decoded().ok()).and_then(|d| CMap::parse(&d, |_| None)) {
        fill(&mut tu, &cmap, if composite { 0xffff } else { 0xff });
    }
    // ToUnicode 가 없는 Adobe 문자 모음(Korea1 등) CID 글꼴은 pdf.js 처럼 UCS2 CMap 을 표로 — 판정 모듈이 표에 없는 코드를 가린다.
    // shortcut: Identity 인코딩(코드 = CID)만, 다른 미리 정의된 인코딩 문서가 나오면 코드 → CID 를 거쳐 셈
    if tu.is_empty() && composite && matches!(name_of(fd, b"Encoding").as_str(), "Identity-H" | "Identity-V") {
        let info = desc_font.as_ref().and_then(|d| d.get::<Dict<'_>>(b"CIDSystemInfo"));
        let field = |k: &[u8]| info.as_ref().and_then(|i| i.get::<hayro_syntax::object::String<'_>>(k)).map(|s| s.to_vec()).unwrap_or_default();
        let family = CidFamily::from_registry_ordering(&field(b"Registry"), &field(b"Ordering"));
        if let Some(cmap) = family.ucs2_cmap().and_then(load_embedded).and_then(|d| CMap::parse(d, load_embedded)) { fill(&mut tu, &cmap, 0xffff) }
    }
    // TrueType 글꼴 파일(FontFile2) — 복합 글꼴은 자손 글꼴의 서술자. 큰 한글 글꼴이 많아 객체 번호만 적어 두고 물을 때 푼다(font_file)
    let (file_oid, inline_file) = match desc_font.as_ref().and_then(|d| d.get::<Dict<'_>>(b"FontDescriptor")).and_then(|fdesc| fdesc.get::<Stream<'_>>(b"FontFile2")) {
        Some(s) => {
            let oid = s.obj_id();
            if oid.obj_number > 0 { (Some(oid), Vec::new()) }
            else { (None, s.decoded().ok().map(|c| c.to_vec()).unwrap_or_default()) }
        }
        None => (None, Vec::new()),
    };
    let mut info = format!("{{\"name\":{},\"subtype\":{},\"composite\":{},\"differences\":[", json_str(&base), json_str(&subtype), composite);
    for (k, (c, n)) in diffs.iter().enumerate() { if k > 0 { info.push(',') } info.push_str(&format!("[{},{}]", c, json_str(n))) }
    info.push_str("],\"toUnicode\":[");
    for (k, (c, u)) in tu.iter().enumerate() { if k > 0 { info.push(',') } info.push_str(&format!("[{},{}]", c, json_str(u))) }
    info.push_str("]}");
    let _ = Number::ZERO;
    FontEntry { info, file_oid, inline_file }
}

pub const GLYPH: f64 = 1.0;
pub const SAVE: f64 = 2.0;
pub const RESTORE: f64 = 3.0;
pub const BEGIN_TEXT: f64 = 4.0;
pub const END_TEXT: f64 = 5.0;
pub const FONT: f64 = 6.0;
pub const XOBJECT: f64 = 7.0;
pub const MARK_BEGIN: f64 = 8.0;
pub const MARK_END: f64 = 9.0;
pub const CLIP_PUSH: f64 = 10.0;
pub const CLIP_POP: f64 = 11.0;
pub const RUN_END: f64 = 12.0;
pub const TEXT_MATRIX: f64 = 13.0;
pub const PATH: f64 = 20.0;
pub const IMAGE: f64 = 21.0;
pub const FORM_BEGIN: f64 = 22.0;
pub const FORM_END: f64 = 23.0;
pub const FONT_KEY: f64 = 24.0;
/// 소프트 마스크(ExtGState /SMask) 그룹의 내용 — pdfjs 는 gs 때 그 폼의 연산자를 그대로 끼워 넣는다. 글 추출은 이 구간을 건너뛴다
pub const SMASK_BEGIN: f64 = 25.0;
pub const SMASK_END: f64 = 26.0;
/// Tz(가로 비율, 퍼센트) — 글 추출 문턱은 pdfjs 처럼 Tz 를 빼고 잰다
pub const HSCALE: f64 = 27.0;
/// [LINE_WIDTH, w] — w 연산자
pub const LINE_WIDTH: f64 = 28.0;
/// [CTM, a, b, c, d, e, f] — 소비 쪽 CTM 에 곱할 행렬
pub const CTM: f64 = 29.0;

struct Events<'f, 'a> { fonts: &'f mut HashMap<String, FontEntry>, image_pages: &'f mut HashMap<String, usize>, image_objs: &'f mut HashMap<String, (ObjectIdentifier, u32, u32)>, image_digests: &'f mut HashMap<String, Option<ImageDigest>>, page: usize, inline_n: usize, buf: Vec<f64>, strs: Vec<String>, last_fill: Option<(usize, f64, f64)>,
    /// 방금 낸 채움 경로 사건의 끝 자리 — 바로 뒤에 딸린 긋기(B)가 오면 한 연산(fillStroke)으로 묶게 표시한다
    fill_end: usize,
    /// 이미 내용을 낸 소프트 마스크 — pdfjs 는 같은 ExtGState 를 다시 써도 한 번만 낸다
    masks: std::collections::HashSet<(u128, Option<u128>, u128, u128)>,
    /// 그림자 해석기와 그 계획(맨 위가 지금 해석 중인 쪽 또는 소프트 마스크)
    shadow: &'f mut Shadow<'a>, plans: Vec<std::vec::IntoIter<Item<'a>>>,
    /// 콜백과 계획이 어긋난 첫 자리 — 이 쪽은 오류로 돌려준다
    err: Option<String>,
    /// 상한에 닿아 내용을 내지 못한 소프트 마스크가 있다
    mask_cut: bool }

fn push_path(buf: &mut Vec<f64>, path: &BezPath) { push_path_form(buf, path, &[]) }

/// 경로 요소 — `re` 로 시작한 하위 경로(요소 자리 re)의 MoveTo 는 5 로 적는다(연산자 목록이 사각형으로 낸다)
fn push_path_form(buf: &mut Vec<f64>, path: &BezPath, re: &[usize]) {
    let n_at = buf.len(); buf.push(0.0);
    let mut n = 0.0;
    for (k, el) in path.elements().iter().enumerate() {
        match *el {
            PathEl::MoveTo(p) => buf.extend_from_slice(&[if re.contains(&k) { 5.0 } else { 0.0 }, p.x, p.y]),
            PathEl::LineTo(p) => buf.extend_from_slice(&[1.0, p.x, p.y]),
            PathEl::QuadTo(a, p) => buf.extend_from_slice(&[2.0, a.x, a.y, p.x, p.y]),
            PathEl::CurveTo(a, b, p) => buf.extend_from_slice(&[3.0, a.x, a.y, b.x, b.y, p.x, p.y]),
            PathEl::ClosePath => buf.push(4.0),
        }
        n += 1.0;
    }
    buf[n_at] = n;
}

fn paint_rgba(p: &hayro_interpret::Paint<'_>) -> [f64; 4] {
    match p {
        hayro_interpret::Paint::Color(c) => { let v = c.to_rgba().to_rgba8(); [v[0] as f64, v[1] as f64, v[2] as f64, v[3] as f64] }
        _ => [-1.0, -1.0, -1.0, 255.0],
    }
}

fn image_id(r: &hayro_interpret::RasterImage<'_>, page: usize, inline_n: &mut usize) -> String {
    let oid = r.stream().obj_id();
    if oid.obj_number > 0 { format!("g_hy_{}_{}", oid.obj_number, oid.gen_number) } else { *inline_n += 1; format!("hy_p{}_{}", page, inline_n) }
}

fn decode_raster(r: &hayro_interpret::RasterImage<'_>) -> Option<ImageEntry> {
    let mut entry: Option<ImageEntry> = None;
    r.with_rgba(|data, alpha| {
        let (iw, ih) = (data.width(), data.height());
        let rgb: Vec<u8> = match data {
            hayro_interpret::ImageData::Rgb(d) => d.data,
            hayro_interpret::ImageData::Luma(d) => d.data.iter().flat_map(|&v| [v, v, v]).collect(),
        };
        // 0 크기·u32 곱 넘침은 아래 index 를 벗어난다 — u64 로 견준다
        if iw == 0 || ih == 0 || rgb.len() as u64 != iw as u64 * ih as u64 * 3 { return }
        entry = Some(match alpha.filter(|a| a.width > 0 && a.height > 0 && a.data.len() as u64 == a.width as u64 * a.height as u64) {
            // 마스크 크기가 다르면 pdf.js 처럼 큰 쪽 크기로 둘 다 가까운 화소로 늘린다(PDFImage drawWidth·resizeRgbImage)
            Some(a) => {
                let (w, h) = (iw.max(a.width), ih.max(a.height));
                // 가로로 긴 그림 + 세로로 긴 마스크처럼 두 원본보다 훨씬 큰 출력은 내지 않는다(1×6000 과 6000×1 → 3,600만 화소)
                if (w as f64) * (h as f64) > 36_000_000.0 || w as u64 * h as u64 > 4 * (iw as u64 * ih as u64 + a.width as u64 * a.height as u64) { return }
                let at = |sw: u32, sh: u32, x: u32, y: u32| ((y as u64 * sh as u64 / h as u64) * sw as u64 + x as u64 * sw as u64 / w as u64) as usize;
                let mut o = Vec::with_capacity((w * h) as usize * 4);
                for y in 0..h { for x in 0..w { let k = at(iw, ih, x, y); o.extend_from_slice(&rgb[k * 3..k * 3 + 3]); o.push(a.data[at(a.width, a.height, x, y)]) } }
                ImageEntry { width: w, height: h, kind: 3, data: o }
            }
            None => ImageEntry { width: iw, height: ih, kind: 2, data: rgb },
        });
    }, None);
    entry
}

/// 그림만 디코딩하는 Device — kordoc 이 그림을 요청할 때 그 쪽을 다시 해석한다
/// 물은 그림(want)은 늘 디코딩하고, 같은 쪽의 다른 그림은 IMAGE_BUDGET 안에서만 미리 디코딩한다 — 넘친 그림(skipped)은 물을 때 다시 해석한다
struct Decoder<'f> { images: &'f HashMap<String, ImageEntry>, got: HashMap<String, ImageEntry>, page: usize, inline_n: usize, want: &'f str, prefetch: bool, bytes: usize, skipped: std::collections::HashSet<String> }

impl Device<'_> for Decoder<'_> {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'_>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'_>>, _: BlendMode, _: bool, _: bool) {}
    fn draw_glyph_run(&mut self, _: &GlyphRun<'_, '_>, _: DrawProps<'_>, _: &DrawMode) {}
    fn draw_image(&mut self, img: Image<'_, '_>, _: ImageDrawProps<'_>) {
        if let Image::Raster(r) = &img {
            let id = image_id(r, self.page, &mut self.inline_n);
            // 건너뛴 그림은 물을 때마다 쪽 전체를 다시 해석하고 그 일이 문서 상한에 쌓인다: 작은 그림까지 미루면 작은 그림 3,000개 든 지도 쪽 뒤의
            // 쪽들을 읽지 못했다. 그림 바이트를 뽑지 않을 때도 글머리·화살표 판정이 묻는 작은 그림은 한 번에 함께 디코딩한다
            if id != self.want && !self.prefetch && (r.width() > SMALL_IMAGE || r.height() > SMALL_IMAGE) { self.skipped.insert(id); return }
            // 화소 3,600만 이하(image-extract MAX_PIXELS). hayro 는 마스크까지 함께 디코딩하므로 마스크 크기도 디코딩 전에 사전으로 잰다
            let mask = mask_stream(r.stream().dict()).map(|s| s.dict().get::<f64>(b"Width").unwrap_or(0.0) * s.dict().get::<f64>(b"Height").unwrap_or(0.0)).unwrap_or(0.0);
            if !self.images.contains_key(&id) && !self.got.contains_key(&id) && (r.width() as f64) * (r.height() as f64) <= 36_000_000.0 && mask <= 36_000_000.0 {
                if id != self.want && self.bytes as u64 + r.width() as u64 * r.height() as u64 * 4 > IMAGE_BUDGET as u64 { self.skipped.insert(id); return }
                if let Some(e) = decode_raster(r) { self.bytes += e.data.len(); self.got.insert(id, e); }
            }
        }
    }
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

/// `sh` 칠하기 — 음영 무늬 행렬이 항등에 그때 CTM(root transform)만 곱한 것이라 그리기 행렬과 같다
fn is_shade(props: &DrawProps<'_>) -> bool {
    matches!(&props.paint, hayro_interpret::Paint::Pattern(p) if matches!(p.as_ref(), hayro_interpret::pattern::Pattern::Shading(sp) if sp.matrix == props.transform))
}

/// 같은 셈의 두 결과가 같다(NaN 끼리도 같다). f32 를 넘는 수(TJ 간격·Tf·Tz·Tc 10^40)는 hayro 와 그림자 해석기가 똑같이 셈해도
/// 무한대에 0 을 곱한 자리가 NaN 이 되고, NaN != NaN 이라 쪽 전체가 어긋남 오류로 사라졌다
fn same_f64(a: f64, b: f64) -> bool { a == b || (a.is_nan() && b.is_nan()) }
fn same_point(a: Point, b: Point) -> bool { same_f64(a.x, b.x) && same_f64(a.y, b.y) }
fn same_affine(a: &Affine, b: &Affine) -> bool { a.as_coeffs().iter().zip(b.as_coeffs().iter()).all(|(x, y)| same_f64(*x, *y)) }
fn same_rect(a: &Rect, b: &Rect) -> bool { same_f64(a.x0, b.x0) && same_f64(a.y0, b.y0) && same_f64(a.x1, b.x1) && same_f64(a.y1, b.y1) }

fn same_path(a: &BezPath, b: &BezPath) -> bool {
    a.elements().len() == b.elements().len() && a.elements().iter().zip(b.elements()).all(|(x, y)| match (x, y) {
        (PathEl::MoveTo(p), PathEl::MoveTo(q)) | (PathEl::LineTo(p), PathEl::LineTo(q)) => same_point(*p, *q),
        (PathEl::QuadTo(p1, p2), PathEl::QuadTo(q1, q2)) => same_point(*p1, *q1) && same_point(*p2, *q2),
        (PathEl::CurveTo(p1, p2, p3), PathEl::CurveTo(q1, q2, q3)) => same_point(*p1, *q1) && same_point(*p2, *q2) && same_point(*p3, *q3),
        (PathEl::ClosePath, PathEl::ClosePath) => true,
        _ => false,
    })
}

/// path.rs fill_path_impl 의 그리기 — (사건 코드, 선 굵기, 사각형, 경로). 넓이가 거의 0 이면 대각선 긋기
fn fill_shape(t: &Affine, path: &BezPath) -> (f64, f64, Option<Rect>, BezPath) {
    use hayro_interpret::util::Float32Ext;
    let bb = fast_bbox(path);
    let (xa, ya) = hayro_interpret::util::x_y_advances(t);
    if !((bb.width() * xa.length()) as f32).is_nearly_zero() && !((bb.height() * ya.length()) as f32).is_nearly_zero() {
        return match path_as_rect(path) { Some(r) => (1.0, -1.0, Some(r), BezPath::new()), None => (1.0, -1.0, None, path.clone()) };
    }
    let mut p = BezPath::new();
    p.move_to((bb.x0, bb.y0));
    p.line_to((bb.x1, bb.y1));
    let scale = xa.length().max(ya.length()) as f32;
    let lw: f32 = if scale > 0.0 { 1.0 / scale } else { 0.001 };
    (3.0, lw as f64, None, p)
}

impl<'a> Events<'_, 'a> {
    fn fail(&mut self, msg: String) { if self.err.is_none() { self.err = Some(msg) } }
    fn s(&mut self, v: String) -> f64 { self.strs.push(v); (self.strs.len() - 1) as f64 }

    /// 클립 — 콘텐츠가 그린 경로(장치 공간)와 채우기 규칙 그대로
    fn emit_clip(&mut self, c: &ClipShape) {
        self.buf.extend_from_slice(&[CLIP_PUSH, if c.even_odd { 1.0 } else { 0.0 }]);
        push_path_form(&mut self.buf, &c.path, &c.re);
    }

    /// 구조 사건과 hayro 가 생략한 덮는 클립은 여기서 낸다. 콜백 자리면 그대로 돌려준다
    fn structural(&mut self, it: Item<'a>) -> Option<Item<'a>> {
        match it {
            Item::Save => self.buf.push(SAVE),
            Item::Restore => self.buf.push(RESTORE),
            Item::BeginText => self.buf.push(BEGIN_TEXT),
            Item::EndText => self.buf.push(END_TEXT),
            Item::TextMatrix => self.buf.push(TEXT_MATRIX),
            Item::FormEnd => self.buf.push(FORM_END),
            Item::WatermarkBegin => {
                let tag = self.s("Artifact".into());
                self.buf.extend_from_slice(&[MARK_BEGIN, tag, -1.0, 0.0, 1.0]);
            }
            Item::WatermarkEnd => self.buf.push(MARK_END),
            Item::Font(n, size, b) => { let n = self.s(n); let b = self.s(b); self.buf.extend_from_slice(&[FONT, n, size as f64, b]) }
            Item::FontKey(fd) => {
                let key = fd.obj_id().map(|id| format!("hy_{}_{}", id.obj_number, id.gen_number)).unwrap_or_default();
                if !key.is_empty() {
                    if !self.fonts.contains_key(&key) { let e = font_entry(&fd); self.fonts.insert(key.clone(), e); }
                    let k = self.s(key);
                    self.buf.extend_from_slice(&[FONT_KEY, k]);
                }
            }
            Item::XObject(n) => { let n = self.s(n); self.buf.extend_from_slice(&[XOBJECT, n]) }
            Item::FormBegin(m, b) => self.buf.extend_from_slice(&[FORM_BEGIN, m[0], m[1], m[2], m[3], m[4], m[5], b[0] as f64, b[1] as f64, b[2] as f64, b[3] as f64]),
            Item::HScale(h) => self.buf.extend_from_slice(&[HSCALE, h as f64]),
            Item::LineWidth(w) => self.buf.extend_from_slice(&[LINE_WIDTH, w as f64]),
            Item::Ctm(m) => { let c = m.as_coeffs(); self.buf.extend_from_slice(&[CTM, c[0], c[1], c[2], c[3], c[4], c[5]]) }
            Item::Clip(false, c) => self.emit_clip(&c),
            Item::Pop(false) => self.buf.push(CLIP_POP),
            other => return Some(other),
        }
        None
    }

    /// 다음 콜백 자리. `sh` 자리는 콜백이 음영 칠하기일 때만 맞고, 아니면 hayro 가 음영을 못 만든 것으로 보고 건너뛴다
    fn next(&mut self, what: &str, shade: bool) -> Option<Item<'a>> {
        if self.err.is_some() { return None }
        loop {
            let Some(it) = self.plans.last_mut().and_then(|p| p.next()) else { self.fail(format!("p{}: callback {} past the end of the plan", self.page, what)); return None };
            match self.structural(it) {
                None => continue,
                Some(Item::Shade { .. }) if !shade => continue,
                Some(it) => return Some(it),
            }
        }
    }

    fn mismatch(&mut self, what: &str, it: &Item<'a>) {
        let exp = match it { Item::Run { .. } => "Run", Item::Draw(..) => "Draw", Item::Shade { .. } => "Shade", Item::Clip(..) => "Clip", Item::Pop(_) => "Pop", Item::FormClip => "FormClip", Item::FormPop => "FormPop",
            Item::Group(_) => "Group", Item::GroupPop => "GroupPop", Item::Image => "Image", Item::MarkBegin => "MarkBegin", Item::MarkEnd => "MarkEnd", _ => "?" };
        self.fail(format!("p{}: callback {} but plan expects {}", self.page, what, exp));
    }

    /// 계획 끝 — 남은 구조 사건·생략 클립을 내고, 콜백 자리가 남았으면 오류
    fn finish(&mut self) {
        let Some(p) = self.plans.pop() else { return };
        for it in p {
            if self.err.is_some() { return }
            match self.structural(it) {
                None | Some(Item::Shade { .. }) => {}
                Some(it) => self.mismatch("<none>", &it),
            }
        }
    }

    /// 소프트 마스크 그룹 폼의 내용을 사건열에 낸다(처음 볼 때 한 번)
    fn mask(&mut self, m: Option<&SoftMask<'a>>, rec: Option<&Rc<MaskRec<'a>>>) {
        let Some(m) = m else { return };
        let Some(rec) = rec.cloned() else { self.fail(format!("p{}: soft mask without a shadow record", self.page)); return };
        if !self.masks.insert(rec.key) { return }
        // 상한에 닿아 계획을 다 만들지 못한 마스크는 hayro 에게 해석시키지 않는다(계획 없이 콜백만 오면 어긋나고, 그 일이 다시 불어난다).
        // 글 추출은 마스크 내용을 읽지 않는다
        let Some(plan) = self.shadow.mask(&rec) else { self.mask_cut = true; return };
        self.buf.push(SMASK_BEGIN);
        self.plans.push(plan.into_iter());
        m.interpret(self);
        self.finish();
        self.buf.push(SMASK_END);
    }

    fn draw(&mut self, rect: Option<&Rect>, path: Option<&BezPath>, props: &DrawProps<'a>, mode: &DrawMode) {
        let Some(it) = self.next("draw", is_shade(props)) else { return };
        let (rec, legacy, cs, form, op) = match it {
            Item::Draw(m, cs, form, op) => (m, None, cs, Some(form), op),
            // 예전 bbox 와 다르면 음영 영역을 예전 bbox 로 다시 만든다 — hayro 가 지금 bbox 로 그린 것과 같은지 먼저 확인한다
            Item::Shade { mask, ctm, nb, lb } => {
                let legacy = (nb != lb).then(|| {
                    let (ec, _, er, ep) = fill_shape(&props.transform, &(ctm.inverse() * nb.to_path(0.1)));
                    let code = if matches!(mode, DrawMode::Stroke(_)) { 3.0 } else { 1.0 };
                    let same = ec == code && match (rect, path, er) { (Some(r), _, Some(e)) => same_rect(r, &e), (_, Some(p), None) => same_path(p, &ep), _ => false };
                    same.then(|| fill_shape(&props.transform, &(ctm.inverse() * lb.to_path(0.1))))
                }).flatten();
                (mask, legacy, None, None, 0)
            }
            it => return self.mismatch("draw", &it)
        };
        if let Some((code, lw, r, p)) = legacy {
            self.mask(props.soft_mask.as_ref(), rec.as_ref());
            let c = paint_rgba(&props.paint);
            let t = props.transform.as_coeffs();
            self.buf.extend_from_slice(&[PATH, code, c[0], c[1], c[2], c[3], lw, t[0], t[1], t[2], t[3], t[4], t[5]]);
            match r { Some(r) => self.buf.extend_from_slice(&[-1.0, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0]), None => push_path(&mut self.buf, &p) }
            return;
        }
        // 넓이 없는 채움을 hayro 는 가는 긋기로 바꿔 준다(path.rs fill_path_impl). 연산자 목록은 pdf.js 처럼 콘텐츠의 채움과 경로 그대로 —
        // 긋기로 내면 그라데이션을 이루는 폭 0 사각형 수백 개가 표 괘선으로 읽힌다
        let zero_fill = (op == 1 || op == 2) && matches!(mode, DrawMode::Stroke(_));
        // hayro 는 B 를 채움·긋기 두 번으로 준다 — 채움 사건 바로 뒤의 딸린 긋기는 6 으로 적어 연산자 목록이 fillStroke 하나로 낸다
        let joined = op == 3 && self.fill_end == self.buf.len() && self.fill_end != 0;
        let (code, lw) = if zero_fill { (op as f64, -1.0) } else { match mode {
            DrawMode::Stroke(sp) if joined => (6.0, sp.line_width as f64),
            DrawMode::Fill(r) => (if matches!(r, hayro_interpret::FillRule::EvenOdd) { 2.0 } else { 1.0 }, -1.0),
            DrawMode::Stroke(sp) => (3.0, sp.line_width as f64),
            DrawMode::FillAndStroke(r, sp) => (if matches!(r, hayro_interpret::FillRule::EvenOdd) { 5.0 } else { 4.0 }, sp.line_width as f64),
            DrawMode::Invisible => return,
        } };
        self.mask(props.soft_mask.as_ref(), rec.as_ref());
        let mut c = paint_rgba(&props.paint);
        // ICCBased·DeviceCMYK 를 거치는 색은 pdf.js 셈(Alternate·Adobe 다항식)으로 — hayro 는 ICC 프로파일로 바꾼다
        if let (Some(cs), hayro_interpret::Paint::Color(col)) = (cs, &props.paint) {
            if let Some(v) = cs.rgb(col.components()) { c[0] = v[0] as f64; c[1] = v[1] as f64; c[2] = v[2] as f64 }
        }
        let t = props.transform.as_coeffs();
        self.buf.extend_from_slice(&[PATH, code, c[0], c[1], c[2], c[3], lw, t[0], t[1], t[2], t[3], t[4], t[5]]);
        // 콘텐츠가 그린 경로 그대로(hayro 는 사각형 모양이면 사각형으로 준다)
        let form = form.filter(|f| zero_fill || match (rect, path) { (Some(r), _) => path_as_rect(&f.path).is_some_and(|fr| same_rect(&fr, r)), (_, Some(p)) => same_path(p, &f.path), _ => false });
        if let Some(f) = form { push_path_form(&mut self.buf, &f.path, &f.re) }
        else if let Some(r) = rect { self.buf.extend_from_slice(&[-1.0, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0]) }
        else if let Some(p) = path { push_path(&mut self.buf, p) }
        if code == 1.0 || code == 2.0 { self.fill_end = self.buf.len() }
    }
}

impl<'a> Device<'a> for Events<'_, 'a> {
    fn draw_path(&mut self, path: &BezPath, props: DrawProps<'a>, mode: &DrawMode) { self.draw(None, Some(path), &props, mode) }
    fn draw_rect(&mut self, rect: &Rect, props: DrawProps<'a>, mode: &DrawMode) { self.draw(Some(rect), None, &props, mode) }
    fn push_clip_path(&mut self, cp: &ClipPath) {
        let Some(it) = self.next("push_clip_path", false) else { return };
        match it {
            // 폼 bbox 클립 — pdfjs 연산자 목록에 없으므로 내지 않는다
            Item::FormClip => {}
            Item::Clip(true, c) if c.rect.is_none() => {
                let rule = matches!(cp.fill, hayro_interpret::FillRule::EvenOdd);
                if !same_path(&c.path, &cp.path) || c.even_odd != rule { return self.fail(format!("p{}: clip path differs from the plan", self.page)) }
                self.emit_clip(&c);
            }
            it => self.mismatch("push_clip_path", &it),
        }
    }
    fn push_clip_rect(&mut self, r: &Rect) {
        let Some(it) = self.next("push_clip_rect", false) else { return };
        match it {
            Item::Clip(true, c) if c.rect.is_some() => {
                if !c.rect.is_some_and(|cr| same_rect(&cr, r)) { return self.fail(format!("p{}: clip rect differs from the plan", self.page)) }
                self.emit_clip(&c);
            }
            it => self.mismatch("push_clip_rect", &it),
        }
    }
    fn push_transparency_group(&mut self, _: f32, m: Option<SoftMask<'a>>, _: BlendMode, _: bool, _: bool) {
        let Some(it) = self.next("push_transparency_group", false) else { return };
        match it { Item::Group(rec) => self.mask(m.as_ref(), rec.as_ref()), it => self.mismatch("push_transparency_group", &it) }
    }
    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, mode: &DrawMode) {
        let Some(it) = self.next("draw_glyph_run", false) else { return };
        let Item::Run { mode: pm, fill_only, glyphs: plan, mask: rec } = it else { return self.mismatch("draw_glyph_run", &it) };
        let m = match mode { DrawMode::Fill(_) => RUN_FILL, DrawMode::Stroke(_) => RUN_STROKE, DrawMode::Invisible => RUN_INVISIBLE, DrawMode::FillAndStroke(..) => 9 };
        let gs = run.glyphs();
        if m != pm || gs.len() != plan.len() { return self.fail(format!("p{}: glyph run differs from the plan (mode {}/{}, {} glyphs vs {})", self.page, m, pm, gs.len(), plan.len())) }
        for (g, p) in gs.iter().zip(plan.iter()) {
            if g.char_code() != p.code.value || !same_affine(&g.transform(), &p.t) { return self.fail(format!("p{}: glyph code {} differs from the plan code {} (or its transform)", self.page, g.char_code(), p.code.value)) }
        }
        self.mask(props.soft_mask.as_ref(), rec.as_ref());
        // 채우고 긋기(2·6 Tr)는 같은 묶음이 채우기·긋기로 두 번 온다 — 글은 한 번만 낸다(pdfjs 와 같게)
        let sig = gs.first().map(|g| { let p = (props.transform * g.transform()).as_coeffs(); (gs.len(), p[4], p[5]) });
        if matches!(mode, DrawMode::Stroke(_)) && sig.is_some() && sig == self.last_fill { self.last_fill = None; return }
        self.last_fill = if matches!(mode, DrawMode::Fill(_)) { sig } else { None };
        // GLYPH[13]은 보통 0, 보이지 않으면(그리지 않음, 다 비침) 1이다. 채우기만 하는 사선 글(0 Tr)은 알파에 따라 구분한다.
        // 5 는 채우기만 하는 흰 글자(채널마다 0xf8 이상). 바탕을 칠했는지는 src/pdf/invisible.ts 가 본다. Type3 글자는 제 색으로 그리기도 해서 뺀다.
        let visibility = if m == RUN_INVISIBLE { 1.0 }
        else if fill_only {
            let [r, g, b, alpha] = paint_rgba(&props.paint);
            let slanted = plan.first().is_some_and(|p| p.pj[1] != 0.0 && p.pj[0] != 0.0);
            let type3 = gs.first().is_some_and(|g| matches!(**g, hayro_interpret::font::Glyph::Type3(_)));
            match alpha as u8 {
                0 => 1.0,
                1..=85 if slanted => 2.0,
                86..=128 if slanted => 3.0,
                // 흰 종이에 25% 이하로 검정을 덧칠한 것만큼 밝은 불투명 글자. 순백·패턴은 제외한다.
                255 if slanted && (192.0..255.0).contains(&r.min(g).min(b)) => 4.0,
                _ if !type3 && r.min(g).min(b) >= 248.0 => 5.0,
                _ => 0.0,
            }
        } else { 0.0 };
        for (g, p) in gs.iter().zip(plan.iter()) {
            let t: Affine = props.transform * g.transform();
            let c = t.as_coeffs();
            let cp = if p.nul { 1114112.0 } else {
                match g.as_unicode() {
                    Some(BfString::Char(ch)) => if ch == '\0' { 1114112.0 } else { ch as u32 as f64 },
                    Some(BfString::String(s)) => -(self.s(s) + 1.0),
                    None => 0.0,
                }
            };
            let n = props.transform * p.next;
            self.buf.extend_from_slice(&[GLYPH, cp, g.char_code() as f64, c[0], c[1], c[2], c[3], c[4], c[5], n.x, n.y, p.aw as f64, p.at as f64, visibility, p.gid as f64, p.raw as f64]);
            self.buf.extend_from_slice(&p.pj);
            self.buf.push(p.tj);
        }
        self.buf.push(RUN_END);
    }
    fn draw_image(&mut self, img: Image<'a, '_>, props: ImageDrawProps<'a>) {
        let Some(it) = self.next("draw_image", false) else { return };
        if !matches!(it, Item::Image) { return self.mismatch("draw_image", &it) }
        // 그림 그리기 속성의 마스크는 늘 비어 있다(image.rs) — 마스크는 앞 push_transparency_group 에서 냈다
        if props.soft_mask.is_some() { return self.fail(format!("p{}: image draw with a soft mask", self.page)) }
        let t = props.transform.as_coeffs();
        let (w, h, mask) = match &img { Image::Raster(r) => (r.width() as f64, r.height() as f64, 0.0), Image::Stencil(s) => (s.width() as f64, s.height() as f64, 1.0) };
        let mut id = String::new();
        if let Image::Raster(r) = &img {
            id = image_id(r, self.page, &mut self.inline_n);
            self.image_pages.entry(id.clone()).or_insert(self.page);
            // 지문 재료는 쪽·폼 내용의 그림만 — 소프트 마스크 안 그림은 Decoder 도 만나지 않는다
            if self.plans.len() == 1 {
                let oid = r.stream().obj_id();
                if oid.obj_number > 0 {
                    self.image_objs.entry(id.clone()).or_insert((oid, r.width(), r.height()));
                } else {
                    self.image_digests.entry(id.clone()).or_insert_with(|| stream_image_digest(r.stream(), r.width(), r.height()));
                }
            }
        }
        let k = self.s(id);
        self.buf.extend_from_slice(&[IMAGE, w, h, t[0], t[1], t[2], t[3], t[4], t[5], mask, k]);
    }
    fn pop_clip(&mut self) {
        let Some(it) = self.next("pop_clip", false) else { return };
        match it { Item::Pop(true) => self.buf.push(CLIP_POP), Item::FormPop => {}, it => self.mismatch("pop_clip", &it) }
    }
    fn pop_transparency_group(&mut self) {
        let Some(it) = self.next("pop_transparency_group", false) else { return };
        if !matches!(it, Item::GroupPop) { self.mismatch("pop_transparency_group", &it) }
    }
    fn begin_marked_content(&mut self, tag: &[u8], props: Option<&hayro_syntax::object::Dict<'_>>) {
        let Some(it) = self.next("begin_marked_content", false) else { return };
        if !matches!(it, Item::MarkBegin) { return self.mismatch("begin_marked_content", &it) }
        let mcid = props.and_then(|d| d.get::<i32>(b"MCID".as_ref())).map(|v| v as f64).unwrap_or(-1.0);
        let t = self.s(String::from_utf8_lossy(tag).into_owned());
        // /ActualText 는 PDF 글 문자열의 바이트를 글자 하나씩으로 싣는다(디코딩은 src/pdf/hayro-meta.ts pdfString). 없으면 0, 있으면 문자열 번호 + 1
        let actual = props.and_then(|d| d.get::<hayro_syntax::object::String<'_>>(b"ActualText".as_ref())).map(|s| { let v: String = s.to_vec().iter().map(|&b| b as char).collect(); self.s(v) + 1.0 }).unwrap_or(0.0);
        // /Artifact 하나로는 머리말·바닥글·장식과 워터마크를 구분할 수 없다.
        // 해석기가 /Properties 이름을 푼 사전에서도 같은 Subtype을 읽는다.
        let watermark = tag == b"Artifact" && props.and_then(|d| d.get::<Name<'_>>(b"Subtype"))
            .is_some_and(|n| n.as_ref() == b"Watermark");
        self.buf.extend_from_slice(&[MARK_BEGIN, t, mcid, actual, if watermark { 1.0 } else { 0.0 }]);
    }
    fn end_marked_content(&mut self) {
        let Some(it) = self.next("end_marked_content", false) else { return };
        if !matches!(it, Item::MarkEnd) { return self.mismatch("end_marked_content", &it) }
        self.buf.push(MARK_END)
    }
}

/// 디코딩한 그림을 쥐는 상한(바이트) — 넘으면 앞 쪽들의 그림부터 놓는다(다시 물으면 그 쪽을 다시 해석한다). 방금 디코딩한 쪽은 모두 둔다
const IMAGE_BUDGET: usize = 128 << 20;
/// 글머리 그림·화살표 판정(src/pdf/image-bullets.ts)이 보는 그림의 최대 변 — 그림 바이트를 뽑지 않을 때 미리 디코딩하는 상한
const SMALL_IMAGE: u32 = 128;

pub struct Doc {
    /// 해석 캐시와 사전 해석기는 pdf 를 빌려 쪽 사이에 쥔다. 빌린 것부터 버리고 pdf 를 거둔다(Drop): 인스턴스를 다음 문서가 이어 쓰므로 새면 쌓인다
    cache: ManuallyDrop<InterpreterCache<'static>>,
    shadow: ManuallyDrop<Shadow<'static>>,
    pdf: *mut Pdf,
    strs: String,
    fonts: HashMap<String, FontEntry>,
    images: HashMap<String, ImageEntry>,
    image_pages: HashMap<String, usize>,
    image_objs: HashMap<String, (ObjectIdentifier, u32, u32)>,
    image_digests: HashMap<String, Option<ImageDigest>>,
    /// 화소를 쥔 그림의 디코딩 순서와 그 바이트 합
    held: std::collections::VecDeque<String>,
    held_bytes: usize,
    /// 쪽마다 hayro 로 해석한 범위와 그 쪽을 해석한 일: 그림을 다시 디코딩할 때 같은 범위만 해석하고 그 일을 문서 상한에 더한다
    page_cuts: HashMap<usize, (Span, Work)>,
    /// 마지막 events 쪽: 상한에 닿아 덜 읽었는지와 그 쪽의 일
    last: (bool, Work),
    /// 마지막 events 쪽: 내용 스트림 하나를 읽을 수 없는 자리에서 멈춰 끝까지 읽지 못했는지
    last_aborted: bool,
    /// 마지막 events 쪽: 풀면 크기 상한을 넘어 읽지 않은 스트림 수
    last_limits: usize,
}

impl Drop for Doc {
    fn drop(&mut self) {
        // SAFETY: cache and shadow borrow from self.pdf; drop both before reclaiming the boxed Pdf.
        unsafe {
            ManuallyDrop::drop(&mut self.cache);
            ManuallyDrop::drop(&mut self.shadow);
            drop(Box::from_raw(self.pdf));
        }
    }
}

impl Doc {
    fn pdf(&self) -> &'static Pdf {
        // SAFETY: self.pdf stays valid and pinned on the heap until Doc::drop runs after cache and shadow drop.
        unsafe { &*self.pdf }
    }
    pub fn new(data: Vec<u8>) -> Result<Doc, hayro_syntax::LoadPdfError> {
        let size = data.len();
        let pdf_ptr = Box::into_raw(Box::new(Pdf::new(data)?));
        // SAFETY: pdf_ptr is non-null, properly aligned, and lives as long as Doc.
        let pdf_ref: &'static Pdf = unsafe { &*pdf_ptr };
        let cache = ManuallyDrop::new(InterpreterCache::new());
        let shadow = ManuallyDrop::new(Shadow::new(pdf_ref.xref(), size));
        Ok(Doc { cache, shadow, pdf: pdf_ptr, strs: String::new(), fonts: HashMap::new(), images: HashMap::new(), image_pages: HashMap::new(), image_objs: HashMap::new(), image_digests: HashMap::new(), held: Default::default(), held_bytes: 0,
            page_cuts: HashMap::new(), last: (false, Work::default()), last_aborted: false, last_limits: 0 })
    }
    /// 문서 상한을 다 썼다: 남은 쪽은 읽지 않는다
    pub fn exhausted(&self) -> bool { self.shadow.exhausted() }
    /// 마지막 events 쪽: 상한에 닿아 덜 읽었는지와 그 쪽의 일
    pub fn last_page(&self) -> (bool, Work) { self.last }
    /// 마지막 events 쪽 내용 스트림 하나(쪽·폼·주석)를 읽을 수 없는 자리에서 멈춰 끝까지 읽지 못했다
    pub fn last_aborted(&self) -> bool { self.last_aborted }
    /// 마지막 events 쪽에서 처음 푼 스트림 가운데 풀면 크기 상한을 넘어 읽지 않은 것의 수
    pub fn last_limits(&self) -> usize { self.last_limits }
    /// 쪽(0부터)의 사건열. 문자열 표는 이어서 strings() 로 받는다. 쪽마다 그때 해석한다: 글꼴·자원 캐시는 문서 하나로 쪽 사이에 쥔다.
    /// 상한에 닿은 쪽은 계획을 끊은 자리까지만 hayro 로 해석한다(last_page 가 알린다)
    pub fn events(&mut self, index: usize) -> Result<Vec<f64>, String> {
        self.last = (false, Work::default());
        self.last_aborted = false;
        self.last_limits = 0;
        // 풀린 스트림은 문서가 쥐므로(쪽 내용·글꼴·객체 스트림) 상한에 닿은 스트림은 처음 푼 쪽에서 센다
        let hits = decode_limit_hits();
        let pdf = self.pdf();
        let Some(page) = pdf.pages().get(index) else { return Ok(Vec::new()) };
        let (mut plan, cut) = self.shadow.page(page);
        let span = match cut {
            None => Span::All,
            Some(Cut::Annots) => Span::Content,
            // 자리를 못 정하면 쪽 내용을 읽지 않는다(계획도 버린다)
            Some(Cut::Ops(k)) => Span::Bytes(cut_at(page.page_stream().unwrap_or(&[]), k).unwrap_or_else(|| { plan.clear(); 0 })),
        };
        let mut ctx = Context::new(Affine::IDENTITY, Rect::new(0.0, 0.0, 1.0, 1.0), &self.cache, pdf.xref(), InterpreterSettings::default());
        let mut ev = Events { fonts: &mut self.fonts, image_pages: &mut self.image_pages, image_objs: &mut self.image_objs, image_digests: &mut self.image_digests, page: index, inline_n: 0, buf: Vec::with_capacity(4096), strs: Vec::new(), last_fill: None, fill_end: 0,
            masks: std::collections::HashSet::new(), shadow: &mut self.shadow, plans: vec![plan.into_iter()], err: None, mask_cut: false };
        run_page(page, span, &mut ctx, &mut ev);
        ev.finish();
        let Events { buf, strs, err, mask_cut, .. } = ev;
        let work = self.shadow.page_work();
        self.shadow.end_page();
        self.page_cuts.insert(index, (span, work));
        self.last = (cut.is_some() || mask_cut, work);
        self.last_aborted = self.shadow.aborted();
        self.last_limits = decode_limit_hits() - hits;
        match err {
            None => { self.strs = strs.join("\u{1}"); Ok(buf) }
            Some(e) => Err(format!("hayro event alignment: {}", e)),
        }
    }
    pub fn strings(&self) -> &str { &self.strs }
    fn ensure_image(&mut self, id: &str, prefetch: bool) {
        if self.images.contains_key(id) { return }
        let Some(&page) = self.image_pages.get(id) else { return };
        // 쪽을 다시 해석하는 일도 문서 상한에 센다: 다 썼으면 디코딩하지 않는다
        if self.shadow.exhausted() { return }
        let (span, work) = self.page_cuts.get(&page).copied().unwrap_or((Span::All, Work::default()));
        self.shadow.charge(Work { plan: 0, ..work });
        let pdf = self.pdf();
        let pages = pdf.pages();
        let Some(p) = pages.get(page) else { return };
        let mut ctx = Context::new(Affine::IDENTITY, Rect::new(0.0, 0.0, 1.0, 1.0), &self.cache, pdf.xref(), InterpreterSettings::default());
        let mut dec = Decoder { images: &self.images, got: HashMap::new(), page, inline_n: 0, want: id, prefetch, bytes: 0, skipped: Default::default() };
        run_page(p, span, &mut ctx, &mut dec);
        let (got, mut skipped) = (dec.got, dec.skipped);
        // 상한을 넘으면 앞서 디코딩한 쪽들의 그림부터 놓는다
        let new_bytes: usize = got.iter().map(|(_, e)| e.data.len()).sum();
        while self.held_bytes + new_bytes > IMAGE_BUDGET {
            let Some(k) = self.held.pop_front() else { break };
            if let Some(e) = self.images.remove(&k) { self.held_bytes -= e.data.len() }
            // 같은 쪽에서 놓은 그림은 못 그린 그림이 아니다: 아래에서 빈 자리로 적으면 다시 물어도 없는 그림이 된다
            skipped.insert(k);
        }
        for (k, e) in got { self.held_bytes += e.data.len(); self.held.push_back(k.clone()); self.images.insert(k, e); }
        // 이 쪽 그림을 다시 해석하지 않게, 못 그린 그림도 빈 자리로 기록
        let ids: Vec<String> = self.image_pages.iter().filter(|(k, &pg)| pg == page && !skipped.contains(*k)).map(|(k, _)| k.clone()).collect();
        for k in ids { self.images.entry(k).or_insert(ImageEntry { width: 0, height: 0, kind: 0, data: Vec::new() }); }
    }
    /// 쪽 보기 상자 [x0,y0,x1,y1] — CropBox∩MediaBox, 겹침이 비면 MediaBox. 상자는 Parent 를 따라 물려받고, 없거나 넓이가 0 이면
    /// MediaBox 는 레터(612×792), CropBox 는 MediaBox. 글 추출이 쪽 밖 글자를 거르고 표·머리글 기하가 쓰는 쪽 크기다
    pub fn page_view(&self, index: usize) -> Vec<f64> {
        let Some(p) = self.pdf().pages().get(index) else { return vec![] };
        let media = bounding_box(p.raw(), b"MediaBox").unwrap_or([0.0, 0.0, 612.0, 792.0]);
        let crop = bounding_box(p.raw(), b"CropBox").unwrap_or(media);
        if crop != media {
            let b = [crop[0].max(media[0]), crop[1].max(media[1]), crop[2].min(media[2]), crop[3].min(media[3])];
            if b[0] <= b[2] && b[1] <= b[3] && b[2] - b[0] > 0.0 && b[3] - b[1] > 0.0 { return b.to_vec() }
        }
        media.to_vec()
    }
    /// 쪽 회전(0·90·180·270) — 물려받는 /Rotate, 90 의 배수가 아니면 0
    pub fn page_rotate(&self, index: usize) -> i32 {
        let Some(p) = self.pdf().pages().get(index) else { return 0 };
        let r = inherited(p.raw(), b"Rotate").and_then(|o| match o { Object::Number(n) => Some(n.as_f64()), _ => None }).unwrap_or(0.0);
        if r % 90.0 != 0.0 { 0 } else { (((r % 360.0) + 360.0) % 360.0) as i32 }
    }
    /// 문서 정보 사전 JSON — 글은 바이트를 그대로 한 글자씩(라틴1), 날짜는 "D:YYYYMMDDHHmmSS"
    pub fn info(&self) -> String {
        let m = self.pdf().metadata();
        let mut o = String::from("{");
        let mut put = |k: &str, v: String| { if o.len() > 1 { o.push(',') } o.push_str(&json_str(k)); o.push(':'); o.push_str(&json_str(&v)) };
        let latin1 = |b: &[u8]| b.iter().map(|&c| c as char).collect::<String>();
        for (k, v) in [("Title", &m.title), ("Author", &m.author), ("Subject", &m.subject), ("Keywords", &m.keywords), ("Creator", &m.creator), ("Producer", &m.producer)] {
            if let Some(v) = v { put(k, latin1(v)) }
        }
        for (k, d) in [("CreationDate", &m.creation_date), ("ModDate", &m.modification_date)] {
            if let Some(d) = d { put(k, format!("D:{:04}{:02}{:02}{:02}{:02}{:02}", d.year, d.month, d.day, d.hour, d.minute, d.second)) }
        }
        o.push('}');
        o
    }
    /// 쪽의 링크 주석 JSON — 숨김·보기 없음 표시가 없는 /Link 의 Rect 와 동작 재료(URI·파일·자바스크립트, 글은 라틴1)
    pub fn links(&self, index: usize) -> String {
        let Some(p) = self.pdf().pages().get(index) else { return "[]".into() };
        let mut o = String::from("[");
        let Some(annots) = p.raw().get::<Array<'_>>(b"Annots") else { return "[]".into() };
        let latin1 = |b: &[u8]| b.iter().map(|&c| c as char).collect::<String>();
        // 사전이 아닌 항목(null 등)은 건너뛴다(interpret_page 의 주석 읽기와 같다)
        for a in annots.filter_iter::<Dict<'_>>() {
            if a.get::<Name<'_>>(b"Subtype").map(|n| n.as_ref() != b"Link").unwrap_or(true) { continue }
            let flags = a.get::<i64>(b"F").unwrap_or(0);
            if flags & (2 | 32) != 0 { continue }
            let rect = a.get::<Array<'_>>(b"Rect").map(|r| r.iter::<f64>().collect::<Vec<_>>()).filter(|r| r.len() == 4)
                .map(|r| [r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3])]).unwrap_or([0.0; 4]);
            // pdf.js parseDestDictionary 와 같은 동작 고르기 — /A, 없으면 /Dest(링크 아님), 없으면 /AA 의 D·U
            let action = a.get::<Dict<'_>>(b"A").or_else(|| if a.contains_key(b"Dest") { None } else {
                a.get::<Dict<'_>>(b"AA").and_then(|aa| if aa.contains_key(b"D") { aa.get::<Dict<'_>>(b"D") } else { aa.get::<Dict<'_>>(b"U") }) });
            let Some(action) = action else { continue };
            let mut entry = format!("{{\"rect\":[{},{},{},{}]", rect[0], rect[1], rect[2], rect[3]);
            match action.get::<Name<'_>>(b"S").as_ref().map(|n| n.as_ref()) {
                Some(b"URI") => match action.get::<Object<'_>>(b"URI") {
                    Some(Object::String(s)) => entry.push_str(&format!(",\"uri\":{}", json_str(&latin1(s.as_bytes())))),
                    Some(Object::Name(n)) => entry.push_str(&format!(",\"uri\":{}", json_str(&format!("/{}", n.as_str())))),
                    _ => continue,
                },
                Some(b"Launch") | Some(b"GoToR") => {
                    // 글이면 그대로, 파일 지정 사전이면 UF·F·Unix·Mac·DOS 가운데 처음 것(글 디코딩은 JS 가 한다)
                    let (key, f) = match action.get::<Object<'_>>(b"F") {
                        Some(Object::String(s)) => ("file", latin1(s.as_bytes())),
                        Some(Object::Dict(d)) => match [b"UF".as_ref(), b"F", b"Unix", b"Mac", b"DOS"].iter().find(|k| d.contains_key(k)).and_then(|k| d.get::<hayro_syntax::object::String<'_>>(k)) {
                            Some(s) => ("filespec", latin1(s.as_bytes())),
                            None => continue,
                        },
                        _ => continue,
                    };
                    entry.push_str(&format!(",\"{}\":{}", key, json_str(&f)));
                    match action.get::<Object<'_>>(b"D") {
                        Some(Object::Name(n)) => entry.push_str(&format!(",\"dest\":{}", json_str(n.as_str()))),
                        Some(Object::String(s)) => entry.push_str(&format!(",\"dest\":{}", json_str(&latin1(s.as_bytes())))),
                        _ => {}
                    }
                }
                Some(b"JavaScript") => {
                    let js = match action.get::<Object<'_>>(b"JS") {
                        Some(Object::String(s)) => latin1(s.as_bytes()),
                        Some(Object::Stream(s)) => s.decoded().map(|d| latin1(&d)).unwrap_or_default(),
                        _ => continue,
                    };
                    entry.push_str(&format!(",\"js\":{}", json_str(&js)));
                }
                _ => continue,
            }
            entry.push('}');
            if o.len() > 1 { o.push(',') }
            o.push_str(&entry);
        }
        o.push(']');
        o
    }
    /// 글꼴 열쇠(FONT_KEY 사건의 문자열)의 정보 JSON
    pub fn font_info(&self, key: &str) -> String { self.fonts.get(key).map(|e| e.info.clone()).unwrap_or_default() }
    pub fn page_count(&self) -> usize { self.pdf().pages().len() }
    /// 디코딩한 그림 (가로, 세로, kind, 화소) — 못 그린 그림은 None
    pub fn image(&mut self, id: &str, prefetch: bool) -> Option<(u32, u32, u8, Vec<u8>)> {
        self.ensure_image(id, prefetch);
        self.images.get(id).filter(|e| e.kind > 0).map(|e| (e.width, e.height, e.kind, e.data.clone()))
    }
    /// 디코딩하지 않은 그림 지문 (가로, 세로, 해시) — 쪽을 다시 해석하지 않는다
    pub fn image_digest(&mut self, id: &str) -> Option<(u32, u32, String)> {
        if !self.image_digests.contains_key(id) {
            let entry = self.image_objs.get(id).copied().and_then(|(oid, iw, ih)| {
                self.pdf().xref().get::<Stream<'_>>(oid).and_then(|s| stream_image_digest(&s, iw, ih))
            });
            self.image_digests.insert(id.to_string(), entry);
        }
        self.image_digests.get(id).and_then(|d| *d).map(|d| (d.width, d.height, format!("{:016x}{:016x}", d.hash_lo, d.hash_hi)))
    }
    /// 글꼴 열쇠의 TrueType 글꼴 파일(없으면 빈 배열)
    pub fn font_file(&self, key: &str) -> Vec<u8> {
        let Some(e) = self.fonts.get(key) else { return Vec::new() };
        if let Some(oid) = e.file_oid {
            return self.pdf().xref().get::<Stream<'_>>(oid).and_then(|s| s.decoded().ok()).map(|c| c.to_vec()).unwrap_or_default();
        }
        e.inline_file.clone()
    }
}


/// hayro 로 해석할 범위: 쪽 전부(내용과 주석), 쪽 내용만, 쪽 내용 앞 n 바이트
#[derive(Clone, Copy)]
enum Span { All, Content, Bytes(usize) }

fn run_page<'a>(page: &Page<'a>, span: Span, ctx: &mut Context<'a>, dev: &mut impl Device<'a>) {
    match span {
        Span::All => interpret_page(page, ctx, dev),
        Span::Content => interpret(page.typed_operations(), page.resources(), ctx, dev),
        Span::Bytes(n) => interpret(TypedIter::new(&page.page_stream().unwrap_or(&[])[..n]), page.resources(), ctx, dev),
    }
}

/// 내용을 k 번째(0부터) 연산자 앞에서 자를 바이트 자리: k 번째 연산자 이름 앞(그 피연산자는 연산자 없이 끝나 버려진다), 그 이름이
/// 풀어 쓴 사본이면(#이 든 이름) k-1 번째 연산자 이름 뒤. hayro 는 잘린 내용을 처음부터 다시 읽고, 인라인 그림 끝(EI) 판정은 뒤 바이트를
/// 보므로 잘린 내용의 연산자가 원래 앞 k 개와 이름·피연산자·자리까지 같을 때만 자리를 준다. 못 정하면 None
fn cut_at(data: &[u8], k: usize) -> Option<usize> {
    if k == 0 { return Some(0) }
    let (base, end) = (data.as_ptr() as usize, data.as_ptr() as usize + data.len());
    let at = |name: &[u8]| { let p = name.as_ptr() as usize; (p >= base && p < end).then(|| p - base) };
    let (mut before, mut cut) = (None, None);
    let mut it = UntypedIter::new(data);
    for i in 0..=k {
        let Some(ins) = it.next() else { break };
        let name: &[u8] = ins.operator;
        if i == k { cut = at(name) } else if i == k - 1 { before = at(name).map(|p| p + name.len()) }
    }
    let cut = cut.or(before)?;
    let (mut a, mut b) = (UntypedIter::new(data), UntypedIter::new(&data[..cut]));
    for _ in 0..k {
        let (Some(x), Some(y)) = (a.next(), b.next()) else { return None };
        let (nx, ny): (&[u8], &[u8]) = (x.operator, y.operator);
        if nx != ny || at(nx) != at(ny) || x.operands != y.operands { return None }
    }
    if b.next().is_some() { return None }
    Some(cut)
}

/// 쪽 사전에서 Parent 를 따라 올라가며 키를 찾는다(물려받는 속성)
fn inherited<'a>(d: &Dict<'a>, key: &[u8]) -> Option<Object<'a>> {
    let mut cur = d.clone();
    for _ in 0..100 {
        if let Some(v) = cur.get::<Object<'_>>(key) { return Some(v) }
        cur = cur.get::<Dict<'_>>(b"Parent")?;
    }
    None
}

/// 물려받는 상자 — 수 네 개 배열을 정규화하고, 넓이가 0 이면 없는 것으로
fn bounding_box(d: &Dict<'_>, key: &[u8]) -> Option<[f64; 4]> {
    let Object::Array(a) = inherited(d, key)? else { return None };
    let v: Vec<f64> = a.iter::<Object<'_>>().map(|o| match o { Object::Number(n) => n.as_f64(), _ => f64::NAN }).collect();
    if v.len() != 4 || v.iter().any(|x| x.is_nan()) { return None }
    let b = [v[0].min(v[2]), v[1].min(v[3]), v[0].max(v[2]), v[1].max(v[3])];
    (b[2] - b[0] > 0.0 && b[3] - b[1] > 0.0).then_some(b)
}

#[cfg(test)]
mod tests {
    use super::{cut_at, GLYPH};

    /// 쪽 하나에 내용 스트림 content 를 담은 PDF
    fn one_page_pdf(content: &str) -> Vec<u8> {
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_string(),
            format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];
        let mut out = String::from("%PDF-1.7\n");
        let mut offs = vec![];
        for (i, o) in objs.iter().enumerate() { offs.push(out.len()); out.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, o)); }
        let x = out.len();
        out.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1));
        for o in offs { out.push_str(&format!("{:010} 00000 n \n", o)); }
        out.push_str(&format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n", objs.len() + 1, x));
        out.into_bytes()
    }

    /// 사건열에 글자 c(유니코드·글자 코드 같음)가 있는가
    fn has_glyph(ev: &[f64], c: char) -> bool { ev.windows(3).any(|w| w == [GLYPH, c as u32 as f64, c as u32 as f64]) }

    #[test]
    fn a_bad_path_operator_is_skipped_and_the_rest_is_read() {
        let after = "BT /F1 12 Tf 72 720 Td (After) Tj ET";
        for bad in ["0 0 m 1 l S", "0 0 m 1.5.5 0 l S", "0 0 m 1e4 0 l S", "1 2 3 re f", ") q Q", "] } { > q Q"] {
            let mut d = super::Doc::new(one_page_pdf(&format!("BT /F1 12 Tf 72 760 Td (Before) Tj ET\n{}\n{}", bad, after))).unwrap();
            let ev = d.events(0).unwrap();
            assert!(has_glyph(&ev, 'A'), "{}", bad);
            assert!(!d.last_aborted(), "{}", bad);
        }
    }

    #[test]
    fn a_stream_that_stops_early_is_reported() {
        // 짝 없는 닫는 구분자(`) q Q`)는 엔진이 건너뛴다: a_bad_path_operator_is_skipped_and_the_rest_is_read
        for bad in ["BT (unclosed Tj ET", "1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 m"] {
            let mut d = super::Doc::new(one_page_pdf(&format!("BT /F1 12 Tf 72 760 Td (Before) Tj ET\n{}\nBT /F1 12 Tf 72 720 Td (After) Tj ET", bad))).unwrap();
            d.events(0).unwrap();
            assert!(d.last_aborted(), "{}", bad);
        }
        let mut d = super::Doc::new(one_page_pdf("0 0 m 1 1 l S\nBT /F1 12 Tf 72 720 Td (After) Tj ET")).unwrap();
        d.events(0).unwrap();
        assert!(!d.last_aborted());
    }

    #[test]
    fn numbers_past_f32_do_not_break_the_page() {
        // hayro 와 그림자 해석기가 같은 자리에 NaN 을 낸다: 어긋남이 아니다
        let big = format!("1{}", "0".repeat(40));
        for line in [format!("BT /F1 12 Tf 72 640 Td [(A) -{} (B)] TJ ET", big), format!("BT /F1 {} Tf 72 640 Td (B) Tj ET", big),
            format!("BT /F1 12 Tf {} Tz 72 640 Td (B) Tj ET", big), format!("BT /F1 12 Tf {} Tc 72 640 Td (BB) Tj ET", big)] {
            let mut d = super::Doc::new(one_page_pdf(&format!("{}\nBT /F1 12 Tf 72 720 Td (Zed) Tj ET", line))).unwrap();
            let ev = d.events(0).unwrap_or_else(|e| panic!("{}: {}", line, e));
            assert!(has_glyph(&ev, 'Z'), "{}", line);
        }
    }

    #[test]
    fn cut_at_stops_before_the_kth_operator() {
        let data: &[u8] = b"q 1 0 0 1 5 5 cm BT /F1 12 Tf (a) Tj ET Q";
        assert_eq!(cut_at(data, 0), Some(0));
        assert_eq!(&data[..cut_at(data, 1).unwrap()], b"q 1 0 0 1 5 5 ");
        assert_eq!(&data[..cut_at(data, 4).unwrap()], b"q 1 0 0 1 5 5 cm BT /F1 12 Tf (a) ");
        assert_eq!(cut_at(data, 6), Some(data.len() - 1));
    }

    #[test]
    fn cut_at_never_keeps_an_escaped_kth_operator() {
        // 이름에 #이 든 연산자(T#6a = Tj)는 자리를 모른다: 앞 연산자 뒤에서 자른다. 앞 것도 그렇다면 자리를 주지 않는다
        let data: &[u8] = b"q T#6a Q";
        assert_eq!(&data[..cut_at(data, 1).unwrap()], b"q");
        assert_eq!(cut_at(b"T#6a T#6a Q", 1), None);
    }

    #[test]
    fn cut_at_checks_inline_image_ends_against_the_whole_content() {
        // 그림 바이트 안의 글자는 연산자가 아니다
        let data: &[u8] = b"BI /W 1 /H 1 /CS /G /BPC 8 ID Tj EI Q";
        assert_eq!(&data[..cut_at(data, 1).unwrap()], b"BI /W 1 /H 1 /CS /G /BPC 8 ID Tj EI ");
        // hayro 는 EI 바로 뒤 낱말들(256바이트까지)이 내용처럼 보이면 그 EI 를 그림 끝으로 본다. 뒤를 잘라도 판정이 같으면 자리를 준다
        let mut long = b"BI /W 1 /H 1 /CS /G /BPC 8 ID \x01 EI q /EI0 gs Q".to_vec();
        for _ in 0..30 { long.extend_from_slice(b" q Q") }
        assert_eq!(&long[..cut_at(&long, 3).unwrap()], b"BI /W 1 /H 1 /CS /G /BPC 8 ID \x01 EI q /EI0 gs ");
        assert!(cut_at(&long, 33).is_some());
        // 그림 바이트 안 EI 뒤가 내용처럼 보이지 않으면(zzzzzz) 다음 EI 가 끝이다. 자른 뒤에도 같은 끝을 고르는지 맞춰 본다
        let data: &[u8] = b"BI /W 1 /H 1 /CS /G /BPC 8 ID \x01 EI zzzzzz EI q Q";
        assert_eq!(&data[..cut_at(data, 2).unwrap()], b"BI /W 1 /H 1 /CS /G /BPC 8 ID \x01 EI zzzzzz EI q ");
    }

    #[test]
    fn image_digest_matches_identical_streams_without_decoding() {
        let px_a = vec![42u8; 16 * 16 * 3];
        let px_b = vec![99u8; 16 * 16 * 3];
        let img = |px: &[u8]| format!(
            "<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length {} >>\nstream\n{}\nendstream",
            px.len(),
            px.iter().map(|&b| b as char).collect::<String>(),
        );
        let content = "q 16 0 0 16 0 0 cm /I1 Do Q q 16 0 0 16 20 0 cm /I2 Do Q q 16 0 0 16 40 0 cm /I3 Do Q";
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /I1 5 0 R /I2 6 0 R /I3 7 0 R >> >> /Contents 4 0 R >>".to_string(),
            format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content),
            img(&px_a),
            img(&px_a),
            img(&px_b),
        ];
        let mut out = String::from("%PDF-1.7\n");
        let mut offs = vec![];
        for (i, o) in objs.iter().enumerate() { offs.push(out.len()); out.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, o)); }
        let x = out.len();
        out.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1));
        for o in offs { out.push_str(&format!("{:010} 00000 n \n", o)); }
        out.push_str(&format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n", objs.len() + 1, x));
        let bytes: Vec<u8> = out.chars().map(|c| c as u8).collect();
        let mut d = super::Doc::new(bytes).unwrap();
        d.events(0).unwrap();
        let d1 = d.image_digest("g_hy_5_0").unwrap();
        let d2 = d.image_digest("g_hy_6_0").unwrap();
        let d3 = d.image_digest("g_hy_7_0").unwrap();
        assert_eq!((d1.0, d1.1), (16, 16));
        assert_eq!(d1, d2);
        assert_ne!(d1.2, d3.2);
        assert!(d.images.is_empty());
    }
}
