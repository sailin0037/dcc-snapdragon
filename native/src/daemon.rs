use crate::surface::{Error, MatrixService, RegionSampler, Result, Sampler};
use crate::tone::{self, Grade, PROFILES, Profile};
use std::ffi::CStr;
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use std::{env, thread};

const PERIOD: Duration = Duration::from_millis(50);
static STOPPING: AtomicBool = AtomicBool::new(false);

extern "C" fn stop(_: libc::c_int) {
    STOPPING.store(true, Ordering::Relaxed);
}

fn lock_file(path: &Path) -> Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|error| format!("Cannot open {} ({error})", path.display()).into())
}

fn clock(id: libc::clockid_t) -> Result<libc::timespec> {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    if unsafe { libc::clock_gettime(id, &mut time) } != 0 {
        return Err("Cannot read the display sample clock".into());
    }
    Ok(time)
}

fn recent_timestamp() -> Result<i64> {
    let time = clock(libc::CLOCK_MONOTONIC)?;
    Ok((time.tv_sec * 1_000_000_000 + time.tv_nsec).saturating_sub(500_000_000))
}

enum Sampling {
    Histogram(Sampler),
    Region {
        sampler: RegionSampler,
        checked: Instant,
    },
}

impl Sampling {
    fn open() -> Result<Self> {
        match Sampler::open() {
            Ok(sampler) => Ok(Self::Histogram(sampler)),
            Err(histogram) => Self::region().map_err(|region| {
                Error::SamplingUnavailable(format!(
                    "The hardware histogram and region sampling are unavailable ({histogram}, {region}). Manual grading is available."
                ))
            }),
        }
    }

    fn region() -> Result<Self> {
        Ok(Self::Region {
            sampler: RegionSampler::open()?,
            checked: Instant::now(),
        })
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Histogram(_) => "histogram",
            Self::Region { .. } => "region",
        }
    }

    fn sample(&mut self) -> Result<Option<f32>> {
        match self {
            Self::Histogram(sampler) => sampler.sample(recent_timestamp()?),
            Self::Region { sampler, checked } => {
                if checked.elapsed() >= Duration::from_secs(1) {
                    sampler.refresh_bounds()?;
                    *checked = Instant::now();
                }
                Ok(sampler
                    .sample(Duration::from_millis(200))
                    .map(tone::median_density))
            }
        }
    }

    fn use_region(self) -> Result<Self> {
        drop(self);
        Self::region().map_err(|error| {
            Error::SamplingUnavailable(format!(
                "Region sampling is unavailable after the hardware histogram stopped ({error}). Manual grading is available."
            ))
        })
    }
}

fn probe(directory: &Path) -> Result<()> {
    let lease = lock_file(&directory.join(".catm-sampler-lock"))?;
    lease
        .try_lock()
        .map_err(|_| "The DCC sampler is busy. Disable CATM before testing.")?;
    let mut sampling = Sampling::open()?;
    let mut started = Instant::now();
    while !STOPPING.load(Ordering::Relaxed) {
        let reading = sampling.sample();
        if matches!(sampling, Sampling::Histogram(_)) && reading.is_err() {
            sampling = sampling.use_region()?;
            started = Instant::now();
            continue;
        }
        if reading?.is_some() {
            println!(
                "{}",
                match sampling {
                    Sampling::Histogram(_) =>
                        "Hardware sampling verified with an HSV Value histogram.",
                    Sampling::Region { .. } =>
                        "SurfaceFlinger region sampling verified with median brightness.",
                }
            );
            return Ok(());
        }
        if started.elapsed() > Duration::from_secs(2) && matches!(sampling, Sampling::Histogram(_))
        {
            sampling = sampling.use_region()?;
            started = Instant::now();
        } else if started.elapsed() > Duration::from_secs(3) {
            return Err("SurfaceFlinger returned no region brightness samples. Keep the display awake and try again.".into());
        }
        thread::sleep(PERIOD);
    }
    Err("Display sampling check stopped".into())
}

struct Session<'a> {
    directory: &'a Path,
    token: &'a str,
    module: &'a Path,
}

fn read_base(path: &Path) -> Result<Option<[f32; 16]>> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot read the manual grade ({error})").into()),
    };
    if content.trim() == "off" {
        return Ok(None);
    }
    let values = content
        .split_ascii_whitespace()
        .map(str::parse::<f32>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| "The manual grade contains an invalid matrix")?;
    let matrix: [f32; 16] = values
        .try_into()
        .map_err(|_| "The manual grade must have 16 matrix entries")?;
    if matrix.iter().any(|value| !value.is_finite())
        || [matrix[3], matrix[7], matrix[11], matrix[15]] != [0.0, 0.0, 0.0, 1.0]
    {
        return Err("The manual grade must be a finite affine matrix".into());
    }
    Ok(Some(matrix))
}

impl Session<'_> {
    fn current(&self) -> bool {
        !STOPPING.load(Ordering::Relaxed)
            && !self.module.join("disable").exists()
            && !self.module.join("remove").exists()
            && fs::read_to_string(self.directory.join("catm-session"))
                .is_ok_and(|value| value.split_ascii_whitespace().next() == Some(self.token))
    }

    fn publish_ready(&self, source: &str) -> Result<()> {
        let pending = self.directory.join(format!(".catm-ready-{}", self.token));
        let uptime = clock(libc::CLOCK_BOOTTIME)?.tv_sec;
        let result = fs::write(&pending, format!("{} {uptime} {source}\n", self.token))
            .and_then(|()| fs::rename(&pending, self.directory.join("catm-ready")));
        if result.is_err() {
            let _ = fs::remove_file(pending);
        }
        result.map_err(|error| format!("Cannot publish adaptive state ({error})").into())
    }

    fn adapt(&self, profile: &Profile) -> Result<()> {
        let lease = lock_file(&self.directory.join(".catm-sampler-lock"))?;
        let mut acquired = false;
        for _ in 0..40 {
            if !self.current() {
                return Ok(());
            }
            if lease.try_lock().is_ok() {
                acquired = true;
                break;
            }
            thread::sleep(PERIOD);
        }
        if !acquired {
            return Err("The display sampler is busy".into());
        }
        if !self.current() {
            return Ok(());
        }
        let base = read_base(&self.directory.join("baseline"))?;
        let service = MatrixService::open()?;
        let mut sampling = Sampling::open()?;
        let mut smoothed = None;
        let mut applied: Option<Grade> = None;
        let mut last_sample = Instant::now();
        let mut heartbeat = last_sample;
        let mut next = last_sample;
        let mut received = false;
        while self.current() {
            next += PERIOD;
            let sample = sampling.sample();
            let now = Instant::now();
            if matches!(sampling, Sampling::Histogram(_))
                && (sample.is_err()
                    || matches!(sample, Ok(None))
                        && now.duration_since(last_sample) > Duration::from_secs(2))
            {
                sampling = sampling.use_region()?;
                last_sample = now;
                smoothed = None;
                received = false;
                continue;
            }
            let mut update = None;
            let first_sample = !received;
            if let Some(density) = sample? {
                let periods = now.duration_since(last_sample).as_secs_f32() / PERIOD.as_secs_f32();
                let density =
                    tone::smooth(smoothed.unwrap_or(density), density, profile.alpha, periods);
                smoothed = Some(density);
                last_sample = now;
                received = true;
                let target = profile.grade(density);
                update = applied.map_or(Some(target), |previous| target.update_from(previous));
            } else if !received && now.duration_since(last_sample) > Duration::from_secs(3) {
                return Err("SurfaceFlinger returned no region brightness samples".into());
            }
            // The region listener can stay quiet on static content while remaining registered.
            let publish = received
                && (first_sample || now.duration_since(heartbeat) >= Duration::from_secs(1));
            if update.is_some() || publish {
                let lock = lock_file(&self.directory.join(".matrix-lock"))?;
                lock.lock()
                    .map_err(|error| format!("Cannot lock DCC matrix state ({error})"))?;
                if !self.current() {
                    return Ok(());
                }
                if let Some(grade) = update {
                    let matrix = match base {
                        Some(base) => grade.layer_over(base),
                        None => profile.matrix(grade),
                    };
                    if matrix.iter().any(|value| !value.is_finite()) {
                        return Err("The adaptive grade would overflow the manual matrix".into());
                    }
                    service.apply(matrix)?;
                    applied = Some(grade);
                }
                if publish {
                    self.publish_ready(sampling.name())?;
                    heartbeat = now;
                }
            }
            let remaining = next.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                next = Instant::now();
            } else {
                thread::sleep(remaining);
            }
        }
        Ok(())
    }
}

pub fn run() -> Result<()> {
    // The platform AIDL is private. Only the verified Android 16 transaction table is used.
    let mut sdk = [0; 92];
    unsafe {
        libc::umask(0o077);
        libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t);
        libc::__system_property_get(c"ro.build.version.sdk".as_ptr(), sdk.as_mut_ptr());
        if CStr::from_ptr(sdk.as_ptr()) != c"36" {
            return Err("CATM targets the Android 16 (SDK 36) SurfaceFlinger interface".into());
        }
    }
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [mode, state] if mode == "probe" => probe(Path::new(state)),
        [mode, state, token, module, id] if mode == "run" => {
            if token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
                return Err("Invalid adaptive session token".into());
            }
            let profile = PROFILES
                .iter()
                .find(|profile| profile.id == id)
                .ok_or("Unknown adaptive profile")?;
            let directory = PathBuf::from(state);
            Session {
                directory: &directory,
                token,
                module: Path::new(module),
            }
            .adapt(profile)
        }
        _ => Err("Expected probe or an adaptive session".into()),
    }
}
