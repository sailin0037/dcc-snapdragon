use std::time::{Duration, Instant};

pub const IDENTITY: [f32; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

#[derive(Default)]
pub struct BlackScreen {
    since: Option<Instant>,
    fade: u8,
}

impl BlackScreen {
    pub fn observe(&mut self, median: f32, now: Instant) -> Option<f32> {
        if median < 0.003 {
            self.since.get_or_insert(now);
        } else if median > 0.005 {
            self.since = None;
        }
        self.since.is_none().then(|| median_density(median))
    }

    pub fn tick(&mut self, now: Instant) -> f32 {
        match self.since {
            Some(since) if now.duration_since(since) >= Duration::from_millis(400) => {
                self.fade = (self.fade + 2).min(8);
            }
            None => self.fade = self.fade.saturating_sub(1),
            _ => {}
        }
        1.0 - f32::from(self.fade) / 8.0
    }
}

pub fn cap_highlights(mut matrix: [f32; 16]) -> [f32; 16] {
    // Limit a neutral input at 85% while preserving black lift and RGB slope ratios.
    let mut scale = 1.0_f32;
    for row in 0..3 {
        let slope = matrix[row] + matrix[row + 4] + matrix[row + 8];
        if slope > 0.0 {
            scale = scale.min(((1.0 - matrix[row + 12]) / (0.85 * slope)).clamp(0.0, 1.0));
        }
    }
    for column in matrix.as_chunks_mut::<4>().0.iter_mut().take(3) {
        for channel in &mut column[..3] {
            *channel *= scale;
        }
    }
    matrix
}

pub fn blend(base: [f32; 16], adaptive: [f32; 16], weight: f32) -> [f32; 16] {
    std::array::from_fn(|i| base[i] * (1.0 - weight) + adaptive[i] * weight)
}

pub struct Profile {
    pub id: &'static str,
    floor: [f32; 2],
    contrast: [f32; 2],
    saturation: f32,
    gain: [f32; 3],
    pub alpha: f32,
}

pub const PROFILES: [Profile; 6] = [
    Profile {
        id: "catm_deep_black",
        floor: [-0.055, -0.015],
        contrast: [1.24, 1.16],
        saturation: 1.22,
        gain: [1.00, 1.00, 1.02],
        alpha: 0.10,
    },
    Profile {
        id: "catm_movie",
        floor: [-0.045, 0.010],
        contrast: [1.20, 1.12],
        saturation: 1.18,
        gain: [1.02, 1.00, 0.96],
        alpha: 0.08,
    },
    Profile {
        id: "catm_sweet_spot",
        floor: [0.000, 0.032],
        contrast: [1.14, 1.24],
        saturation: 1.30,
        gain: [1.05, 0.98, 1.02],
        alpha: 0.18,
    },
    Profile {
        id: "catm_bit_bright",
        floor: [0.015, 0.045],
        contrast: [1.16, 1.26],
        saturation: 1.28,
        gain: [1.03, 1.02, 1.04],
        alpha: 0.18,
    },
    Profile {
        id: "catm_esports_bright",
        floor: [0.025, 0.060],
        contrast: [1.20, 1.32],
        saturation: 1.38,
        gain: [1.12, 0.94, 1.05],
        alpha: 0.25,
    },
    Profile {
        id: "catm_esports_only",
        floor: [0.035, 0.075],
        contrast: [1.25, 1.38],
        saturation: 1.45,
        gain: [1.16, 0.92, 1.08],
        alpha: 0.30,
    },
];

pub fn shadow_density(bins: &[i64]) -> Option<f32> {
    if !(4..=4096).contains(&bins.len()) || bins.iter().any(|&count| count < 0) {
        return None;
    }
    let mut total = 0.0;
    let mut dark = 0.0;
    let mut bright = 0.0;
    let quartile = bins.len() as f64 / 4.0;
    for (index, &count) in bins.iter().enumerate() {
        let count = count as f64;
        total += count;
        dark += count * (quartile - index as f64).clamp(0.0, 1.0);
        bright += count * (quartile - (bins.len() - 1 - index) as f64).clamp(0.0, 1.0);
    }
    (total > 0.0).then(|| (dark / total * (1.0 - bright / total)) as f32)
}

#[derive(Clone, Copy)]
pub struct Grade {
    floor: f32,
    contrast: f32,
}

pub fn smooth(previous: f32, density: f32, alpha: f32, periods: f32) -> f32 {
    let weight = 1.0 - (1.0 - alpha).powf(periods);
    previous + weight * (density - previous)
}

pub fn median_density(median: f32) -> f32 {
    let darkness = 1.0 - median;
    darkness * darkness
}

impl Profile {
    pub fn grade(&self, density: f32) -> Grade {
        let position = ((density - 0.10) / 0.75).clamp(0.0, 1.0);
        let interpolate = |[first, last]: [f32; 2]| first + (last - first) * position;
        Grade {
            floor: interpolate(self.floor),
            contrast: interpolate(self.contrast),
        }
    }

    pub fn matrix(&self, grade: Grade) -> [f32; 16] {
        let weights = [0.2126, 0.7152, 0.0722];
        let mut matrix = [0.0; 16];
        for (output, gain) in self.gain.into_iter().enumerate() {
            for (input, weight) in weights.into_iter().enumerate() {
                let own_channel = if input == output {
                    self.saturation
                } else {
                    0.0
                };
                matrix[input * 4 + output] =
                    (weight * (1.0 - self.saturation) + own_channel) * grade.contrast * gain;
            }
            matrix[12 + output] = grade.floor * gain;
        }
        matrix[15] = 1.0;
        matrix
    }
}

impl Grade {
    pub fn layer_over(self, mut base: [f32; 16]) -> [f32; 16] {
        // Left-multiply the base by an affine RGB gain and lift. Its alpha row
        // is [0, 0, 0, 1], so the lift contributes only to the last column.
        for column in base.as_chunks_mut::<4>().0 {
            let lift = self.floor * column[3];
            for channel in &mut column[..3] {
                *channel = self.contrast.mul_add(*channel, lift);
            }
        }
        base
    }

    pub fn update_from(self, previous: Self) -> Option<Self> {
        let floor_change = self.floor - previous.floor;
        let contrast_change = self.contrast - previous.contrast;
        if floor_change.abs() < 0.002 && contrast_change.abs() < 0.006 {
            return None;
        }
        Some(Self {
            floor: previous.floor + floor_change.clamp(-0.004, 0.004),
            contrast: previous.contrast + contrast_change.clamp(-0.012, 0.012),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn black_screen_fades_without_another_sample_and_recovers_gradually() {
        let mut guard = BlackScreen::default();
        let start = Instant::now();
        let grade = PROFILES[5].matrix(PROFILES[5].grade(1.0));
        assert_eq!(guard.observe(0.0, start), None);
        assert_eq!(guard.tick(start + Duration::from_millis(399)), 1.0);
        for (tick, expected) in [0.75, 0.5, 0.25, 0.0].into_iter().enumerate() {
            assert_eq!(
                guard.tick(start + Duration::from_millis(400 + 50 * tick as u64)),
                expected
            );
        }
        let wake = start + Duration::from_secs(1);
        assert_eq!(guard.observe(0.004, wake), None);
        assert_eq!(blend(IDENTITY, grade, guard.tick(wake)), IDENTITY);
        assert!(guard.observe(0.1, wake).is_some());
        let fading = blend(IDENTITY, grade, guard.tick(wake));
        assert_eq!(fading[12], grade[12] * 0.125);
    }

    #[test]
    fn highlight_ceiling_preserves_offsets_and_scales_rgb_uniformly() {
        for profile in &PROFILES[4..] {
            let original = profile.matrix(profile.grade(1.0));
            let limited = cap_highlights(original);
            assert_eq!(limited[12..], original[12..]);
            let scale = limited[0] / original[0];
            assert!(scale < 1.0);
            for row in 0..3 {
                assert!((limited[row + 4] - original[row + 4] * scale).abs() < 1e-6);
                let white = (limited[row] + limited[row + 4] + limited[row + 8]) * 0.85;
                assert!(white + limited[row + 12] <= 1.000001);
            }
        }
    }

    #[test]
    fn adaptive_layer_transforms_the_base_output_and_keeps_alpha() {
        let base = [
            0.5, 0.25, 0.0, 0.0, 0.0, 0.75, 0.125, 0.0, 0.0, 0.125, 1.0, 0.0, -0.125, 0.0, 0.125,
            1.0,
        ];
        let grade = Grade {
            contrast: 1.5,
            floor: 0.0625,
        };
        assert_eq!(
            grade.layer_over(base),
            [
                0.75, 0.375, 0.0, 0.0, 0.0, 1.125, 0.1875, 0.0, 0.0, 0.1875, 1.5, 0.0, -0.125,
                0.0625, 0.25, 1.0,
            ],
        );
    }

    #[test]
    fn histogram_uses_pixel_counts_and_both_tails() {
        assert_eq!(shadow_density(&[0; 4]), None);
        assert_eq!(shadow_density(&[10, 0, -1, 0]), None);
        assert_eq!(shadow_density(&[10, 0, 0, 0]), Some(1.0));
        assert_eq!(shadow_density(&[10, 0, 0, 10]), Some(0.25));
        assert_eq!(shadow_density(&[0, 0, 0, 10]), Some(0.0));
        assert!(shadow_density(&[0, 0, 0]).is_none());
        assert_eq!(median_density(0.0), 1.0);
        assert_eq!(median_density(0.5), 0.25);
        assert_eq!(median_density(1.0), 0.0);
    }

    #[test]
    fn curves_preserve_affine_alpha_and_damp_changes() {
        for profile in &PROFILES {
            assert!(profile.id.starts_with("catm_"));
            let bright = profile.grade(0.0);
            let dark = profile.grade(1.0);
            assert!(bright.floor < dark.floor);
            let matrix = profile.matrix(dark);
            assert_eq!(
                [matrix[3], matrix[7], matrix[11], matrix[15]],
                [0., 0., 0., 1.]
            );
            assert!(matrix.iter().all(|value| value.is_finite()));
            assert!(bright.update_from(bright).is_none());
            let step = dark.update_from(bright).unwrap();
            assert!((step.floor - bright.floor).abs() <= 0.004001);
            assert!((step.contrast - bright.contrast).abs() <= 0.012001);
            assert!((smooth(0., 1., profile.alpha, 1.) - profile.alpha).abs() < 0.000001);
        }
    }
}
