use serde::Deserialize;

pub const HOST: &str = "note";
pub const BOARD: &str = "canvas";

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub seq: u64,
    pub slot: u8,
    pub top: i32,
    pub expanded: bool,
    pub hidden: bool,
}

#[derive(Debug, PartialEq)]
pub struct Clip {
    pub y: i32,
    pub height: i32,
    pub offset: i32,
    pub full_height: i32,
}

impl Layout {
    pub fn check(&self, sender: &str, last: u64) -> Result<(), &'static str> {
        if sender != HOST || self.seq <= last || self.slot > 1 {
            return Err("denied");
        }
        Ok(())
    }

    // Measure in logical pixels. Only the host can choose a block's vertical origin.
    pub fn clip(&self, viewport: i32) -> Option<Clip> {
        let header = 64;
        if self.hidden || viewport <= header {
            return None;
        }
        let (top, full_height) = if self.expanded {
            (header, viewport - header)
        } else {
            (self.top, 320)
        };
        let y = top.max(header);
        let bottom = top.saturating_add(full_height).min(viewport);
        if bottom <= y {
            return None;
        }
        Some(Clip {
            y,
            height: bottom - y,
            offset: y - top,
            full_height,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(top: i32) -> Layout {
        Layout {
            seq: 4,
            slot: 0,
            top,
            expanded: false,
            hidden: false,
        }
    }

    #[test]
    fn clips_without_rescaling() {
        assert_eq!(
            at(-20).clip(600),
            Some(Clip {
                y: 64,
                height: 236,
                offset: 84,
                full_height: 320
            })
        );
        assert_eq!(at(500).clip(600).unwrap().height, 100);
        for top in [i32::MIN, -256, 600, i32::MAX] {
            assert!(at(top).clip(600).is_none());
        }
    }

    #[test]
    fn modal_wins_over_expansion() {
        let mut r = at(-600);
        r.expanded = true;
        assert_eq!(r.clip(600).unwrap().height, 536);
        r.hidden = true;
        assert!(r.clip(600).is_none());
    }

    #[test]
    fn rejects_wrong_source_replay_and_unknown_block() {
        assert!(at(0).check(BOARD, 0).is_err());
        assert!(at(0).check(HOST, 4).is_err());
        assert!(at(0).check(HOST, 3).is_ok());
        assert!(Layout { slot: 2, ..at(0) }.check(HOST, 0).is_err());
    }
}
