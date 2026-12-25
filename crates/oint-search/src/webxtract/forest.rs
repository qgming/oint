//! Quantized GBDT decision-tree forest loader and evaluator.
//!
//! Ported from Webxtract v0.0.7 (`research/v10/forest.js`, MIT License, Copyright (c) 2026 Tae Kim).

use std::sync::LazyLock;

static WEIGHTS: &[u8] = include_bytes!("weights.bin");

#[derive(Debug, Clone)]
pub struct Forest {
    base: f64,
    roots: Vec<usize>,
    feature: Vec<u8>,
    value: Vec<f64>,
    right: Vec<usize>,
}

impl Forest {
    /// Evaluates the sigmoid-activated GBDT forest on feature vector `x`.
    #[inline]
    pub fn eval(&self, x: &[f64]) -> f64 {
        let mut s = self.base;
        for &root in &self.roots {
            let mut i = root;
            loop {
                let f = self.feature[i];
                if f == 255 {
                    break;
                }
                let fv = x.get(f as usize).copied().unwrap_or(f64::NAN);
                i = if fv <= self.value[i] {
                    i + 1
                } else {
                    self.right[i]
                };
            }
            s += self.value[i];
        }
        1.0 / (1.0 + (-s).exp())
    }

    pub fn tree_count(&self) -> usize {
        self.roots.len()
    }

    pub fn node_count(&self) -> usize {
        self.feature.len()
    }
}

pub struct Forests {
    pub page: Forest,
    pub title: Forest,
    pub author: Forest,
    pub date: Forest,
    pub root: Forest,
    pub semantic: Forest,
    pub structure: Forest,
    pub complete: Forest,
    pub passage: Forest,
    pub intent: Forest,
}

impl Forests {
    #[inline]
    pub fn body(&self, x: &[f64]) -> f64 {
        (self.semantic.eval(x) + self.structure.eval(x)) * 0.5
    }
}

pub static MODELS: LazyLock<Forests> = LazyLock::new(|| load_forests(WEIGHTS));

fn load_forests(bytes: &[u8]) -> Forests {
    let mut offset = 0usize;

    let read_f32_le = |off: &mut usize| -> f64 {
        let v = f32::from_le_bytes([
            bytes[*off],
            bytes[*off + 1],
            bytes[*off + 2],
            bytes[*off + 3],
        ]);
        *off += 4;
        v as f64
    };

    let mut read_forest = || -> Forest {
        let base = read_f32_le(&mut offset);
        let count = bytes[offset] as usize;
        offset += 1;

        let mut roots = Vec::with_capacity(count);
        let mut feature = Vec::new();
        let mut value = Vec::new();
        let mut right = Vec::new();

        fn unpack(
            bytes: &[u8],
            offset: &mut usize,
            feature: &mut Vec<u8>,
            value: &mut Vec<f64>,
            right: &mut Vec<usize>,
        ) {
            let i = feature.len();
            let f = bytes[*offset];
            *offset += 1;
            feature.push(f);
            right.push(0);
            if f >= 160 {
                feature[i] = 255;
                let next = bytes[*offset];
                *offset += 1;
                let code = (f as u16) * 256 + (next as u16);
                if code == 65535 {
                    let v = f32::from_be_bytes([
                        bytes[*offset],
                        bytes[*offset + 1],
                        bytes[*offset + 2],
                        bytes[*offset + 3],
                    ]);
                    *offset += 4;
                    value.push(v as f64);
                } else {
                    value.push(((code as i32) - 53248) as f64 / 4096.0);
                }
            } else {
                let raw = u16::from_le_bytes([bytes[*offset], bytes[*offset + 1]]);
                *offset += 2;
                let thresh = f32::from_bits((raw as u32) << 16) as f64;
                value.push(thresh);
                unpack(bytes, offset, feature, value, right);
                right[i] = feature.len();
                unpack(bytes, offset, feature, value, right);
            }
        }

        for _ in 0..count {
            roots.push(feature.len());
            unpack(bytes, &mut offset, &mut feature, &mut value, &mut right);
        }

        Forest {
            base,
            roots,
            feature,
            value,
            right,
        }
    };

    let page = read_forest();
    let title = read_forest();
    let author = read_forest();
    let date = read_forest();
    let mut root = read_forest();
    let mut semantic = read_forest();
    let mut structure = read_forest();
    let complete = read_forest();
    let mut passage = read_forest();
    let intent = read_forest();

    // `weights.bin` from Webxtract v0.0.7 was compacted by `research/v10/compile.mjs`,
    // which remaps split feature indices in `root` (32 compact slots -> 53 full root features)
    // and `semantic`/`structure`/`passage` (99 compact slots -> 137 full body features).
    // Expand the split indices back to canonical full feature indices once at load time so
    // evaluation has zero runtime remapping overhead.
    const ROOT_SLOTS: [u8; 32] = [
        0, 1, 2, 3, 4, 5, 6, 13, 15, 16, 22, 23, 24, 30, 31, 32, 33, 34, 35, 36, 37, 39, 40, 42,
        43, 44, 45, 46, 48, 49, 50, 52,
    ];
    const BODY_SLOTS: [u8; 99] = [
        0, 1, 2, 3, 4, 5, 6, 8, 9, 14, 17, 19, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35,
        36, 37, 40, 41, 42, 45, 46, 48, 49, 52, 53, 54, 55, 57, 58, 59, 60, 61, 64, 65, 66, 67, 68,
        69, 72, 78, 81, 82, 83, 84, 86, 87, 90, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103,
        104, 106, 107, 108, 109, 110, 111, 112, 113, 114, 116, 117, 118, 119, 120, 121, 122, 123,
        124, 125, 126, 127, 128, 129, 132, 133, 134, 135, 136,
    ];
    let expand_slots = |forest: &mut Forest, slots: &[u8]| {
        for f in &mut forest.feature {
            if *f != 255 {
                *f = slots[*f as usize];
            }
        }
    };
    expand_slots(&mut root, &ROOT_SLOTS);
    expand_slots(&mut semantic, &BODY_SLOTS);
    expand_slots(&mut structure, &BODY_SLOTS);
    expand_slots(&mut passage, &BODY_SLOTS);

    assert_eq!(
        offset,
        bytes.len(),
        "Invalid v10 model weights: consumed {offset} of {} bytes",
        bytes.len()
    );

    Forests {
        page,
        title,
        author,
        date,
        root,
        semantic,
        structure,
        complete,
        passage,
        intent,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_all_ten_v10_forests_byte_exact() {
        let m = &*MODELS;
        assert_eq!(m.page.tree_count(), 20);
        assert_eq!(m.page.node_count(), 180);
        assert_eq!(m.title.tree_count(), 37);
        assert_eq!(m.title.node_count(), 481);
        assert_eq!(m.author.tree_count(), 54);
        assert_eq!(m.author.node_count(), 810);
        assert_eq!(m.date.tree_count(), 32);
        assert_eq!(m.date.node_count(), 288);
        assert_eq!(m.root.tree_count(), 35);
        assert_eq!(m.root.node_count(), 525);
        assert_eq!(m.semantic.tree_count(), 51);
        assert_eq!(m.semantic.node_count(), 969);
        assert_eq!(m.structure.tree_count(), 48);
        assert_eq!(m.structure.node_count(), 816);
        assert_eq!(m.complete.tree_count(), 16);
        assert_eq!(m.complete.node_count(), 144);
        assert_eq!(m.passage.tree_count(), 40);
        assert_eq!(m.passage.node_count(), 680);
        assert_eq!(m.intent.tree_count(), 12);
        assert_eq!(m.intent.node_count(), 108);

        let z = [0.0f64; 100];
        let p = m.body(&z);
        assert!(p.is_finite() && (0.0..=1.0).contains(&p));
    }
}
