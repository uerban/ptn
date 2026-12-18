//! Block-relative integer arrays for immutable graph and spatial indices.
//! Each block stores its minimum and fixed-width unsigned differences.
//! Construction measures bounds first, then writes each slot once.
const BLOCK: usize = 64;
#[derive(Debug, Clone, PartialEq, Eq)]
struct Header {
    base: u32,
    word: u32,
    width: u32,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Packed {
    len: usize,
    headers: Vec<Header>,
    words: Vec<u32>,
}
impl Packed {
    pub(crate) fn from_slice(values: &[u32]) -> Self {
        let mut layout = Layout::new(values.len());
        for (i, &v) in values.iter().enumerate() {
            layout.observe(i, v);
        }
        let mut result = layout.allocate();
        for (i, &v) in values.iter().enumerate() {
            result.write(i, v);
        }
        result
    }
    pub(crate) fn write(&mut self, i: usize, v: u32) {
        assert!(i < self.len);
        let h = &self.headers[i / BLOCK];
        if h.width == 0 {
            debug_assert_eq!(v, h.base);
            return;
        }
        let offset = (i % BLOCK) * h.width as usize;
        let word = h.word as usize + offset / 32;
        let shift = offset % 32;
        let delta = v - h.base;
        debug_assert!(delta <= u32::MAX >> (32 - h.width));
        self.words[word] |= delta << shift;
        if shift + h.width as usize > 32 {
            self.words[word + 1] |= delta >> (32 - shift);
        }
    }
    pub(crate) fn len(&self) -> usize {
        self.len
    }
    #[inline]
    pub(crate) fn get(&self, i: usize) -> u32 {
        assert!(i < self.len);
        let h = &self.headers[i / BLOCK];
        let offset = (i % BLOCK) * h.width as usize;
        let word = h.word as usize + offset / 32;
        let shift = offset % 32;
        let lane = u64::from(self.words[word]) | (u64::from(self.words[word + 1]) << 32);
        let mask = (1u64 << h.width) - 1;
        h.base + ((lane >> shift) & mask) as u32
    }
    pub(crate) fn heap_bytes(&self) -> usize {
        self.headers.capacity() * core::mem::size_of::<Header>()
            + self.words.capacity() * core::mem::size_of::<u32>()
    }
}

/// Collect bounds in arbitrary slot order, then allocate exactly once.
pub(crate) struct Layout {
    len: usize,
    headers: Vec<Header>,
}
impl Layout {
    pub(crate) fn new(len: usize) -> Self {
        Self {
            len,
            headers: (0..len.div_ceil(BLOCK))
                .map(|_| Header {
                    base: u32::MAX,
                    word: 0,
                    width: 0,
                })
                .collect(),
        }
    }
    pub(crate) fn observe(&mut self, i: usize, v: u32) {
        assert!(i < self.len);
        let h = &mut self.headers[i / BLOCK];
        h.base = h.base.min(v);
        h.word = h.word.max(v);
    }
    pub(crate) fn allocate(mut self) -> Packed {
        let mut total = 0;
        for (i, h) in self.headers.iter_mut().enumerate() {
            h.width = 32 - (h.word - h.base).leading_zeros();
            h.word = total as u32;
            total += ((self.len - i * BLOCK).min(BLOCK) * h.width as usize).div_ceil(32);
        }
        Packed {
            len: self.len,
            headers: self.headers,
            // Two sentinel words allow one unbranched 64-bit lane read,
            // including zero-width blocks at the end of the array.
            words: vec![0; total + 2],
        }
    }
}

/// Fast direct indexing for chain columns with a common 8, 16 or 32-bit width.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Narrow {
    len: usize,
    shift: usize,
    mask: u32,
    words: Vec<u32>,
}
impl Narrow {
    pub(crate) fn new(len: usize, max: u32) -> Self {
        let shift = if max <= u8::MAX as u32 {
            2
        } else if max <= u16::MAX as u32 {
            1
        } else {
            0
        };
        let width = 32 >> shift;
        Self {
            len,
            shift,
            mask: u32::MAX >> (32 - width),
            words: vec![0; len.div_ceil(1 << shift)],
        }
    }
    #[inline]
    pub(crate) fn get(&self, i: usize) -> u32 {
        assert!(i < self.len);
        let shift = (i & ((1 << self.shift) - 1)) << (5 - self.shift);
        (self.words[i >> self.shift] >> shift) & self.mask
    }
    pub(crate) fn write(&mut self, i: usize, value: u32) {
        assert!(i < self.len);
        debug_assert!(value <= self.mask);
        let shift = (i & ((1 << self.shift) - 1)) << (5 - self.shift);
        self.words[i >> self.shift] |= value << shift;
    }
    pub(crate) fn len(&self) -> usize {
        self.len
    }
    pub(crate) fn heap_bytes(&self) -> usize {
        self.words.capacity() * 4
    }
}

/// Restore CSR offsets after using them as write cursors.
pub(crate) fn restore_offsets(offsets: &mut [u32]) {
    let last = offsets.len() - 1;
    offsets.copy_within(..last, 1);
    offsets[0] = 0;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_every_width_and_partial_blocks() {
        let values: Vec<u32> = (0..=32)
            .flat_map(|width| {
                let mask = if width == 0 {
                    0
                } else {
                    u32::MAX >> (32 - width)
                };
                (0..BLOCK).map(move |i| match i {
                    0 => 0,
                    1 => mask,
                    _ => (i as u32).wrapping_mul(0x9e3779b9) & mask,
                })
            })
            .chain([u32::MAX, 0, 123])
            .collect();
        let packed = Packed::from_slice(&values);
        assert_eq!(packed.len(), values.len());
        for (i, &v) in values.iter().enumerate() {
            assert_eq!(packed.get(i), v, "slot {i}");
        }
    }

    #[test]
    fn arbitrary_slot_order_preserves_values_and_counts_heap() {
        let values = [10, 11, 12, 13, 14];
        let mut layout = Layout::new(values.len());
        for i in [3, 0, 4, 1, 2] {
            layout.observe(i, values[i]);
        }
        let mut packed = layout.allocate();
        for i in [4, 0, 2, 1, 3] {
            packed.write(i, values[i]);
        }
        assert_eq!(packed.heap_bytes(), 12 + 4 + 8);
        assert_eq!(
            (0..values.len()).map(|i| packed.get(i)).collect::<Vec<_>>(),
            values
        );
        let constant = Packed::from_slice(&[u32::MAX; 65]);
        assert_eq!(constant.heap_bytes(), 24 + 8);
        assert_eq!(constant.get(64), u32::MAX);
        assert_eq!(Packed::from_slice(&[]).heap_bytes(), 8);
    }
    #[test]
    fn narrow_columns_use_the_smallest_lossless_width() {
        for (limit, bytes) in [(255, 1), (256, 2), (65535, 2), (65536, 4), (u32::MAX, 4)] {
            let mut array = Narrow::new(2, limit);
            array.write(1, limit);
            assert_eq!(array.get(0), 0);
            assert_eq!(array.get(1), limit);
            assert_eq!(array.heap_bytes(), (2 * bytes as usize).div_ceil(4) * 4);
        }
    }
}
