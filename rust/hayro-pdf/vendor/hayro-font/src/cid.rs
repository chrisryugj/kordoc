use crate::CMapResolverFn;
use crate::CharCode;
use crate::FontLoader;
use crate::GlyphId;
use crate::generated::glyph_names;
use crate::program::{FontProgram, ProgramKind};
use crate::standard_font::{StandardMatch, select_standard_font};
use crate::{
    FallbackFontQuery, FontFlags, FontQuery, read_to_unicode, stretch_factor, strip_subset_prefix,
};
use hayro_cmap::{BfString, CMap, CharacterCollection, CidFamily, WritingMode};
use hayro_syntax::object;
use hayro_syntax::object::Dict;
use hayro_syntax::object::Name;
use hayro_syntax::object::Stream;
use hayro_syntax::object::dict::keys::*;
use hayro_syntax::object::{Array, Object};
use kurbo::Vec2;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;
use std::ops::Deref;

#[derive(Debug)]
pub(crate) struct Type0Font {
    program: FontProgram,
    horizontal: bool,
    dw: f32,
    dw2: (f32, f32),
    widths: Widths<f32>,
    encoding: CMap,
    to_unicode: Option<CMap>,
    widths2: Widths<[f32; 3]>,
    cid_to_gid_map: CidToGIdMap,
    postscript_name: Option<String>,
    font_flags: Option<FontFlags>,
    fallback: bool,
    to_unicode_is_cid_indexed: bool,
}

impl Type0Font {
    pub(crate) fn new(dict: &Dict<'_>, loader: &FontLoader<'_>) -> Option<Self> {
        let cmap_resolver = loader.cmap_resolver;
        let cmap = read_encoding(&dict.get::<Object<'_>>(ENCODING)?, cmap_resolver, 0)?;

        let horizontal = cmap.metadata().writing_mode != Some(WritingMode::Vertical);

        let descendant_font = dict
            .get::<Array<'_>>(DESCENDANT_FONTS)?
            .iter::<Dict<'_>>()
            .next()?;
        let font_descriptor = descendant_font
            .get::<Dict<'_>>(FONT_DESC)
            .unwrap_or_default();

        let character_collection = cmap
            .metadata()
            .character_collection
            .clone()
            .filter(|cc| cc.family != CidFamily::AdobeIdentity)
            .or_else(|| read_cid_system_info(&descendant_font));

        let widths = descendant_font
            .get::<Array<'_>>(W)
            .and_then(|a| read_widths(&a))
            .unwrap_or_default();

        let (program, fallback, _is_standard_fallback) =
            match load_program(&font_descriptor, loader) {
                Some(program) => (program, false, false),
                None => {
                    let is_cjk = character_collection.as_ref().is_some_and(|cc| {
                        matches!(
                            cc.family,
                            CidFamily::AdobeJapan1
                                | CidFamily::AdobeGB1
                                | CidFamily::AdobeCNS1
                                | CidFamily::AdobeKorea1
                        )
                    });
                    // CJK font names often contain generic words like "Sans" or "Serif".
                    let standard = select_standard_font(dict, &font_descriptor)
                        .filter(|(_, kind)| !is_cjk || *kind != StandardMatch::Generic);

                    let (query, is_standard) = if let Some((standard, _)) = standard {
                        (FontQuery::Standard(standard), true)
                    } else {
                        let mut query =
                            FallbackFontQuery::new(dict, &font_descriptor, widths.values());
                        query.character_collection = character_collection.clone();

                        (FontQuery::Fallback(query), false)
                    };

                    (loader.programs.resolve(&query)?, true, is_standard)
                }
            };

        let default_width = descendant_font.get::<f32>(DW).unwrap_or(1000.0);
        let dw2 = descendant_font
            .get::<[f32; 2]>(DW2)
            .map(|v| (v[0], v[1]))
            .unwrap_or((880.0, -1000.0));

        let widths2 = descendant_font
            .get::<Array<'_>>(W2)
            .and_then(|a| read_widths2(&a))
            .unwrap_or_default();
        let needs_inverse = program.kind() == ProgramKind::Cff && program.is_cid_keyed();
        let cid_to_gid_map = CidToGIdMap::new(&descendant_font, needs_inverse).unwrap_or_default();
        let mut to_unicode = read_to_unicode(dict, cmap_resolver);
        let mut to_unicode_is_cid_indexed = false;

        if to_unicode.is_none()
            && let Some(cc) = character_collection.as_ref()
            && let Some(ucs2_name) = cc.family.ucs2_cmap()
            && let Some(data) = (cmap_resolver)(ucs2_name)
        {
            let resolver = cmap_resolver.clone();
            if let Some(ucs2_cmap) = CMap::parse(data, move |n| (resolver)(n)) {
                to_unicode = Some(ucs2_cmap);
                to_unicode_is_cid_indexed = true;
            }
        }

        let postscript_name = dict
            .get::<Name<'_>>(BASE_FONT)
            .map(|n| strip_subset_prefix(n.as_str()).to_string());

        let font_flags = font_descriptor
            .get::<u32>(FLAGS)
            .and_then(FontFlags::from_bits);

        Some(Self {
            horizontal,
            encoding: cmap,
            to_unicode,
            program,
            dw: default_width,
            dw2,
            widths,
            widths2,
            cid_to_gid_map,
            postscript_name,
            font_flags,
            fallback,
            to_unicode_is_cid_indexed,
        })
    }

    pub(crate) fn map_code(&self, code: CharCode) -> GlyphId {
        let Some(cid) = self.code_to_cid(code) else {
            return GlyphId::NOTDEF;
        };

        let to_unicode_key = if self.to_unicode_is_cid_indexed {
            cid
        } else {
            code.value
        };

        if self.fallback
            && let Some(glyph) = self.map_via_unicode(to_unicode_key)
        {
            if self.wants_vertical_form(code, cid)
                && let Some(vertical) = self.program.vertical_glyph(glyph)
            {
                return vertical;
            }

            return glyph;
        }

        match self.program.kind() {
            ProgramKind::Sfnt => self.cid_to_gid_map.map(cid as u16),
            ProgramKind::Cff => {
                if self.program.is_cid_keyed() {
                    // Acrobat applies `CIDToGIDMap`s to CFF fonts inversely (pdf.js PR 15563).
                    if matches!(self.cid_to_gid_map, CidToGIdMap::Identity) {
                        self.program.glyph_by_cid(cid).unwrap_or(GlyphId::NOTDEF)
                    } else {
                        GlyphId::new(self.cid_to_gid_map.inverse_map(GlyphId::new(cid)) as u32)
                    }
                } else {
                    self.cid_to_gid_map.map(cid as u16)
                }
            }
            ProgramKind::Type1 => GlyphId::new(cid),
        }
    }

    fn wants_vertical_form(&self, code: CharCode, cid: u32) -> bool {
        if self.horizontal {
            return false;
        }

        std::iter::successors(self.encoding.base(), |cmap| cmap.base())
            .find(|cmap| cmap.metadata().writing_mode != Some(WritingMode::Vertical))
            .is_some_and(|horizontal| horizontal.lookup_cid_code(code.value, code.len) != Some(cid))
    }

    fn map_via_unicode(&self, key: u32) -> Option<GlyphId> {
        let to_unicode = self.to_unicode.as_ref()?;

        let unicode = to_unicode.lookup_bf_string(key).or_else(|| {
            for len in 0..4 {
                if let Some(code) = to_unicode.lookup_cid_code(key, len)
                    && let Some(code) = char::from_u32(code)
                {
                    return Some(BfString::Char(code));
                }
            }

            None
        })?;

        let string = match unicode {
            BfString::Char(c) => return self.char_glyph(c),
            BfString::String(s) => s,
        };

        if !self.to_unicode_is_cid_indexed || self.program.kind() != ProgramKind::Sfnt {
            return None;
        }

        let mut chars = string.chars();
        let glyph = match (chars.next(), chars.next(), chars.next()) {
            (Some(c), Some(selector), None) if is_variation_selector(selector) => self
                .program
                .cmap_variant_glyph(c, selector)
                .or_else(|| self.program.cmap_glyph(c)),
            _ => None,
        };

        Some(glyph.unwrap_or(GlyphId::NOTDEF))
    }

    fn char_glyph(&self, c: char) -> Option<GlyphId> {
        match self.program.kind() {
            ProgramKind::Sfnt => self.program.cmap_glyph(c),
            ProgramKind::Cff | ProgramKind::Type1 => {
                glyph_names::get_reverse(c).and_then(|name| self.program.glyph_by_name(name))
            }
        }
    }

    fn code_to_cid(&self, code: CharCode) -> Option<u32> {
        self.encoding.lookup_cid_code(code.value, code.len)
    }

    pub(crate) fn program(&self) -> FontProgram {
        self.program.clone()
    }

    pub(crate) fn glyph_stretch(&self, glyph: GlyphId, code: CharCode) -> f64 {
        if self.fallback
            && let Some(cid) = self.code_to_cid(code)
            && let Some(actual_width) = self.program.advance_width(glyph)
            // Stretching to `DW` gives bad results, so only explicit `W` entries count.
            && let Some(expected_width) = self.widths.get(cid)
        {
            return stretch_factor(expected_width, actual_width);
        }

        1.0
    }

    pub(crate) fn font_data(&self) -> Option<crate::FontData> {
        match self.program.kind() {
            ProgramKind::Sfnt | ProgramKind::Cff => Some(self.program.data().clone()),
            ProgramKind::Type1 => None,
        }
    }

    pub(crate) fn postscript_name(&self) -> Option<&str> {
        self.postscript_name.as_deref()
    }

    pub(crate) fn weight(&self) -> Option<u32> {
        self.program.weight()
    }

    pub(crate) fn is_italic(&self) -> bool {
        if let Some(flags) = &self.font_flags
            && flags.contains(FontFlags::ITALIC)
        {
            return true;
        }
        self.program.is_italic()
    }

    pub(crate) fn is_serif(&self) -> bool {
        self.font_flags
            .as_ref()
            .is_some_and(|f| f.contains(FontFlags::SERIF))
    }

    pub(crate) fn is_monospace(&self) -> bool {
        if let Some(flags) = &self.font_flags
            && flags.contains(FontFlags::FIXED_PITCH)
        {
            return true;
        }
        self.program.is_monospace()
    }

    pub(crate) fn code_advance(&self, code: CharCode) -> Vec2 {
        let cid = self.code_to_cid(code).unwrap_or(0);
        if self.horizontal {
            Vec2::new(self.horizontal_width(cid) as f64, 0.0)
        } else if let Some([w, _, _]) = self.widths2.get(cid) {
            Vec2::new(0.0, w as f64)
        } else {
            Vec2::new(0.0, self.dw2.1 as f64)
        }
    }

    fn horizontal_width(&self, cid: u32) -> f32 {
        self.widths.get(cid).unwrap_or(self.dw)
    }

    pub(crate) fn is_horizontal(&self) -> bool {
        self.horizontal
    }

    pub(crate) fn read_code(&self, bytes: &[u8], offset: usize) -> CharCode {
        let mut value = 0_u32;

        for (len, byte) in (1..=4).zip(&bytes[offset..]) {
            value = (value << 8) | *byte as u32;

            if self.encoding.lookup_cid_code(value, len).is_some() {
                return CharCode { value, len };
            }
        }

        CharCode::single_byte(bytes[offset])
    }

    pub(crate) fn origin_displacement(&self, code: CharCode) -> Vec2 {
        let cid = self.code_to_cid(code).unwrap_or(0);

        if self.is_horizontal() {
            Vec2::default()
        } else if let Some([_, v1, v2]) = self.widths2.get(cid) {
            Vec2::new(-v1 as f64, -v2 as f64)
        } else {
            Vec2::new(-self.horizontal_width(cid) as f64 / 2.0, -self.dw2.0 as f64)
        }
    }

    pub(crate) fn char_code_to_unicode(&self, code: CharCode) -> Option<BfString> {
        let to_unicode = self.to_unicode.as_ref()?;

        if self.to_unicode_is_cid_indexed {
            return to_unicode.lookup_bf_string(self.code_to_cid(code).unwrap_or(0));
        }

        to_unicode.lookup_bf_string(code.value).or_else(|| {
            // Some `ToUnicode` maps use `cidrange` instead of `bfrange` (pdfjs_issue9367).
            let value = (1..=4).find_map(|len| to_unicode.lookup_cid_code(code.value, len))?;
            char::from_u32(value).map(BfString::Char)
        })
    }
}

#[derive(Debug, Default)]
enum CidToGIdMap {
    #[default]
    Identity,
    Mapped {
        forward: Vec<u16>,
        inverse: FxHashMap<GlyphId, u16>,
    },
}

impl CidToGIdMap {
    fn new(dict: &Dict<'_>, with_inverse: bool) -> Option<Self> {
        if let Some(name) = dict.get::<Name<'_>>(CID_TO_GID_MAP) {
            if name.deref() == IDENTITY {
                Some(Self::Identity)
            } else {
                None
            }
        } else if let Some(stream) = dict.get::<Stream<'_>>(CID_TO_GID_MAP) {
            let decoded = stream.decoded_data().ok()?;
            let forward: Vec<u16> = decoded
                .as_chunks::<2>()
                .0
                .iter()
                .take(usize::from(u16::MAX) + 1)
                .map(|gid| u16::from_be_bytes(*gid))
                .collect();

            let mut inverse = FxHashMap::default();
            if with_inverse {
                inverse.reserve(forward.len());
                for (cid, gid) in forward.iter().enumerate() {
                    inverse.insert(GlyphId::new(u32::from(*gid)), cid as u16);
                }
            }

            Some(Self::Mapped { forward, inverse })
        } else {
            None
        }
    }

    fn map(&self, code: u16) -> GlyphId {
        match self {
            Self::Identity => GlyphId::new(code as u32),
            Self::Mapped { forward, .. } => forward
                .get(usize::from(code))
                .map_or(GlyphId::NOTDEF, |gid| GlyphId::new(u32::from(*gid))),
        }
    }

    fn inverse_map(&self, gid: GlyphId) -> u16 {
        match self {
            Self::Identity => gid.to_u32() as u16,
            Self::Mapped { inverse, .. } => {
                inverse.get(&gid).copied().unwrap_or(gid.to_u32() as u16)
            }
        }
    }
}

fn load_program(descriptor: &Dict<'_>, loader: &FontLoader<'_>) -> Option<FontProgram> {
    // Ignore the CIDFont subtype, as some PDFs pair it with the wrong font file.
    let stream = descriptor
        .get::<Stream<'_>>(FONT_FILE2)
        .or_else(|| descriptor.get::<Stream<'_>>(FONT_FILE3))
        // `FontFile` is not allowed for CIDFonts, but Acrobat accepts it (PDFBOX-2599).
        .or_else(|| descriptor.get::<Stream<'_>>(FONT_FILE))?;

    loader.programs.load(&stream)
}

#[derive(Debug, Default)]
struct Widths<T> {
    ranges: BTreeMap<u32, (u32, T)>,
}

impl<T: Copy> Widths<T> {
    fn new(entries: Vec<(u32, u32, T)>) -> Self {
        let mut ranges = BTreeMap::new();

        for (first, last, value) in entries {
            if let Some((&start, &(end, old))) = ranges.range(..first).next_back()
                && end >= first
            {
                ranges.insert(start, (first - 1, old));

                if end > last {
                    ranges.insert(last + 1, (end, old));
                }
            }

            while let Some((&start, &(end, old))) = ranges.range(first..=last).next() {
                ranges.remove(&start);

                if end > last {
                    ranges.insert(last + 1, (end, old));
                }
            }

            ranges.insert(first, (last, value));
        }

        Self { ranges }
    }

    fn values(&self) -> impl Iterator<Item = T> + '_ {
        self.ranges.values().map(|(_, value)| *value)
    }

    fn get(&self, cid: u32) -> Option<T> {
        let (_, &(last, value)) = self.ranges.range(..=cid).next_back()?;

        (cid <= last).then_some(value)
    }
}

fn read_widths(arr: &Array<'_>) -> Option<Widths<f32>> {
    let mut ranges = vec![];
    let mut iter = arr.flex_iter();

    loop {
        if let Some((mut first, range)) = iter.next::<(u32, Array<'_>)>() {
            for width in range.iter::<f32>() {
                ranges.push((first, first, width));
                first = first.checked_add(1)?;
            }
        } else if let Some((first, last, width)) = iter.next::<(u32, u32, f32)>() {
            if first <= last {
                ranges.push((first, last, width));
            }
        } else {
            break;
        }
    }

    Some(Widths::new(ranges))
}

fn read_widths2(arr: &Array<'_>) -> Option<Widths<[f32; 3]>> {
    let mut ranges = vec![];
    let mut iter = arr.flex_iter();

    loop {
        if let Some((mut first, range)) = iter.next::<(u32, Array<'_>)>() {
            let mut iter = range.iter::<f32>();

            while let Some(w) = iter.next() {
                let v1 = iter.next()?;
                let v2 = iter.next()?;
                ranges.push((first, first, [w, v1, v2]));
                first = first.checked_add(1)?;
            }
        } else if let Some((first, last, w, v1, v2)) = iter.next::<(u32, u32, f32, f32, f32)>() {
            if first <= last {
                ranges.push((first, last, [w, v1, v2]));
            }
        } else {
            break;
        }
    }

    Some(Widths::new(ranges))
}

fn read_cid_system_info(descendant_font: &Dict<'_>) -> Option<CharacterCollection> {
    let info = descendant_font.get::<Dict<'_>>(CIDSYSTEMINFO)?;
    let registry = info.get::<object::String<'_>>(REGISTRY)?;
    let ordering = info.get::<object::String<'_>>(ORDERING)?;
    let supplement = info.get::<i32>(SUPPLEMENT).unwrap_or(0);
    let family = CidFamily::from_registry_ordering(registry.deref(), ordering.deref());

    Some(CharacterCollection { family, supplement })
}

fn read_encoding(object: &Object<'_>, cmap_resolver: &CMapResolverFn, depth: u32) -> Option<CMap> {
    const MAX_DEPTH: u32 = 16;
    if depth >= MAX_DEPTH {
        return None;
    }

    match object {
        Object::Name(n) => {
            let cmap_type = hayro_cmap::CMapName::from_bytes(n.deref());
            match cmap_type {
                hayro_cmap::CMapName::IdentityH => Some(CMap::identity_h()),
                hayro_cmap::CMapName::IdentityV => Some(CMap::identity_v()),
                _ => {
                    let data = (cmap_resolver)(cmap_type)?;
                    let resolver = cmap_resolver.clone();
                    CMap::parse(data, move |n| (resolver)(n))
                }
            }
        }
        Object::Stream(s) => {
            if let Some(base @ (Object::Name(_) | Object::Stream(_))) =
                s.dict().get::<Object<'_>>(USE_CMAP)
            {
                let base = read_encoding(&base, cmap_resolver, depth + 1)?;
                return CMap::parse_with_base(&s.decoded_data().ok()?, base);
            }

            let decoded = s.decoded_data().ok()?;
            let resolver = cmap_resolver.clone();
            CMap::parse(&decoded, move |n| (resolver)(n))
        }
        _ => None,
    }
}

fn is_variation_selector(c: char) -> bool {
    matches!(u32::from(c), 0xFE00..=0xFE0F | 0xE0100..=0xE01EF)
}

#[cfg(test)]
mod tests {
    use crate::standard_font::StandardFont;
    use crate::{CMapResolverFn, FontCache, FontQuery, FontResolverFn};
    use hayro_syntax::object::{Dict, FromBytes};
    use std::sync::{Arc, Mutex};

    fn query_for(base_font: &str, ordering: &str) -> String {
        let data = format!(
            "<< /Type /Font /Subtype /Type0 /BaseFont /{base_font} /Encoding /Identity-H \
             /DescendantFonts [ << /Type /Font /Subtype /CIDFontType0 \
             /CIDSystemInfo << /Registry (Adobe) /Ordering ({ordering}) /Supplement 0 >> >> ] >>"
        );
        let dict = Dict::from_bytes(data.as_bytes()).unwrap();
        let queries = Arc::new(Mutex::new(vec![]));
        let recorded = queries.clone();
        let font_resolver: FontResolverFn = Arc::new(move |query| {
            recorded.lock().unwrap().push(match query {
                FontQuery::Standard(s) => format!("{s:?}"),
                FontQuery::Fallback(f) => format!("{:?}", f.character_collection.as_ref()?.family),
            });
            Some(StandardFont::Helvetica.get_font_data())
        });
        let cmap_resolver: CMapResolverFn = Arc::new(|_| None);

        let _ = FontCache::new().font(&dict, &font_resolver, &cmap_resolver);
        queries.lock().unwrap().join(", ")
    }

    #[test]
    fn non_embedded_cjk_fonts() {
        assert_eq!(query_for("NotoSansKR-Regular", "Korea1"), "AdobeKorea1");
        assert_eq!(query_for("SourceHanSerifSC", "GB1"), "AdobeGB1");
        assert_eq!(query_for("TimesNewRomanPSMT", "GB1"), "TimesRoman");
        assert_eq!(query_for("ArialMT", "Japan1"), "Helvetica");
        assert_eq!(query_for("NotoSans-Regular", "Identity"), "Helvetica");
    }
}
