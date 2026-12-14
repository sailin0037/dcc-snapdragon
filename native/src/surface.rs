use std::ffi::{CStr, c_char, c_int, c_void};
use std::fmt;
use std::ptr::{NonNull, null_mut};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

// Android 16 android.gui.ISurfaceComposer defines these offsets from FIRST_CALL_TRANSACTION.
const PHYSICAL_IDS: u32 = 6;
const PHYSICAL_TOKEN: u32 = 7;
const DISPLAY_STATE: u32 = 11;
const SAMPLE_ATTRIBUTES: u32 = 35;
const ENABLE_SAMPLING: u32 = 36;
const DISPLAY_SAMPLE: u32 = 37;
const ADD_REGION_LISTENER: u32 = 40;
const REMOVE_REGION_LISTENER: u32 = 41;
const CLIENT_MATRIX: u32 = 1015;
const HSV_888: i32 = 0x37;
const HSV_VALUE: i8 = 1 << 2;
const SAMPLE_FRAMES: i64 = 10;

pub enum Error {
    Operation(String),
    SamplingUnavailable(String),
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self::Operation(message)
    }
}

impl From<&str> for Error {
    fn from(message: &str) -> Self {
        Self::Operation(message.into())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Operation(message) | Self::SamplingUnavailable(message) => message.fmt(formatter),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[link(name = "binder_ndk")]
unsafe extern "C" {
    fn AIBinder_Class_define(
        descriptor: *const c_char,
        create: extern "C" fn(*mut c_void) -> *mut c_void,
        destroy: extern "C" fn(*mut c_void),
        transact: extern "C" fn(*mut c_void, u32, *const c_void, *mut c_void) -> c_int,
    ) -> *mut c_void;
    fn AIBinder_associateClass(binder: *mut c_void, class: *const c_void) -> bool;
    fn AIBinder_new(class: *const c_void, data: *mut c_void) -> *mut c_void;
    fn AIBinder_getUserData(binder: *mut c_void) -> *mut c_void;
    fn AIBinder_decStrong(binder: *mut c_void);
    fn AIBinder_prepareTransaction(binder: *mut c_void, input: *mut *mut c_void) -> c_int;
    fn AIBinder_transact(
        binder: *mut c_void,
        code: u32,
        input: *mut *mut c_void,
        output: *mut *mut c_void,
        flags: u32,
    ) -> c_int;
    fn AParcel_delete(parcel: *mut c_void);
    fn AParcel_getDataPosition(parcel: *const c_void) -> i32;
    fn AParcel_getDataSize(parcel: *const c_void) -> i32;
    fn AParcel_readStatusHeader(parcel: *const c_void, status: *mut *mut c_void) -> c_int;
    fn AStatus_getExceptionCode(status: *const c_void) -> i32;
    fn AStatus_getServiceSpecificError(status: *const c_void) -> i32;
    fn AStatus_delete(status: *mut c_void);
    fn AParcel_readInt32(parcel: *const c_void, value: *mut i32) -> c_int;
    fn AParcel_readInt64(parcel: *const c_void, value: *mut i64) -> c_int;
    fn AParcel_readByte(parcel: *const c_void, value: *mut i8) -> c_int;
    fn AParcel_readFloat(parcel: *const c_void, value: *mut f32) -> c_int;
    fn AParcel_readStrongBinder(parcel: *const c_void, value: *mut *mut c_void) -> c_int;
    fn AParcel_readInt64Array(
        parcel: *const c_void,
        data: *mut c_void,
        allocator: unsafe extern "C" fn(*mut c_void, i32, *mut *mut i64) -> bool,
    ) -> c_int;
    fn AParcel_writeStrongBinder(parcel: *mut c_void, binder: *mut c_void) -> c_int;
    fn AParcel_writeInt32(parcel: *mut c_void, value: i32) -> c_int;
    fn AParcel_writeInt64(parcel: *mut c_void, value: i64) -> c_int;
    fn AParcel_writeFloat(parcel: *mut c_void, value: f32) -> c_int;
    fn AParcel_writeBool(parcel: *mut c_void, value: bool) -> c_int;
    fn AParcel_writeByte(parcel: *mut c_void, value: i8) -> c_int;
}

fn check(code: c_int) -> Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(format!("Binder status {code}").into())
    }
}

struct Binder(NonNull<c_void>);

impl Drop for Binder {
    fn drop(&mut self) {
        // The service manager and readStrongBinder each transfer one strong reference.
        unsafe { AIBinder_decStrong(self.0.as_ptr()) };
    }
}

impl Binder {
    fn connect(service: &CStr, interface: &CStr) -> Result<Self> {
        extern "C" fn create(data: *mut c_void) -> *mut c_void {
            data
        }
        extern "C" fn destroy(_: *mut c_void) {}
        extern "C" fn reject(_: *mut c_void, _: u32, _: *const c_void, _: *mut c_void) -> c_int {
            -libc::EBADMSG
        }
        // Both descriptors are nul-terminated. No local Binder object is created.
        // Android exports the manager entry point at runtime but omits it from the SDK stubs.
        let manager =
            unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"AServiceManager_checkService".as_ptr()) };
        if manager.is_null() {
            return Err("Android Binder service discovery is unavailable".into());
        }
        let check_service: unsafe extern "C" fn(*const c_char) -> *mut c_void =
            unsafe { std::mem::transmute(manager) };
        let binder = NonNull::new(unsafe { check_service(service.as_ptr()) })
            .map(Self)
            .ok_or_else(|| format!("{} is unavailable", service.to_string_lossy()))?;
        let class = unsafe { AIBinder_Class_define(interface.as_ptr(), create, destroy, reject) };
        if class.is_null() || !unsafe { AIBinder_associateClass(binder.0.as_ptr(), class) } {
            return Err(format!(
                "{} has an unexpected Binder descriptor",
                service.to_string_lossy()
            )
            .into());
        }
        Ok(binder)
    }

    fn call(&self, code: u32, arguments: impl FnOnce(&Parcel) -> Result<()>) -> Result<Parcel> {
        let mut input = Parcel(null_mut());
        let mut reply = Parcel(null_mut());
        // prepareTransaction writes the interface token. transact consumes input and sets it to null.
        unsafe { check(AIBinder_prepareTransaction(self.0.as_ptr(), &mut input.0))? };
        arguments(&input)?;
        unsafe {
            check(AIBinder_transact(
                self.0.as_ptr(),
                code,
                &mut input.0,
                &mut reply.0,
                0,
            ))?
        };
        if reply.0.is_null() {
            return Err("Missing Binder reply".into());
        }
        Ok(reply)
    }

    fn aidl(&self, code: u32, arguments: impl FnOnce(&Parcel) -> Result<()>) -> Result<Parcel> {
        let reply = self.call(code, arguments)?;
        reply.status()?;
        Ok(reply)
    }

    fn display(&self) -> Result<Binder> {
        let mut ids = Vec::new();
        self.aidl(PHYSICAL_IDS, |_| Ok(()))?.array(&mut ids)?;
        let [id] = ids.as_slice() else {
            return Err("CATM requires exactly one connected physical display".into());
        };
        self.aidl(PHYSICAL_TOKEN, |p| unsafe {
            check(AParcel_writeInt64(p.0, *id))
        })?
        .binder()
    }
}

struct Parcel(*mut c_void);

impl Drop for Parcel {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { AParcel_delete(self.0) };
        }
    }
}

impl Parcel {
    fn status(&self) -> Result<()> {
        let mut status = null_mut();
        unsafe {
            check(AParcel_readStatusHeader(self.0, &mut status))?;
            if status.is_null() {
                return Err("Missing AIDL status".into());
            }
            let exception = AStatus_getExceptionCode(status);
            let service = AStatus_getServiceSpecificError(status);
            AStatus_delete(status);
            if exception == 0 {
                Ok(())
            } else {
                Err(format!("AIDL exception {exception}, service error {service}").into())
            }
        }
    }

    fn i32(&self) -> Result<i32> {
        let mut value = 0;
        unsafe { check(AParcel_readInt32(self.0, &mut value))? };
        Ok(value)
    }

    fn i64(&self) -> Result<i64> {
        let mut value = 0;
        unsafe { check(AParcel_readInt64(self.0, &mut value))? };
        Ok(value)
    }

    fn byte(&self) -> Result<i8> {
        let mut value = 0;
        unsafe { check(AParcel_readByte(self.0, &mut value))? };
        Ok(value)
    }

    fn binder(&self) -> Result<Binder> {
        let mut binder = null_mut();
        unsafe { check(AParcel_readStrongBinder(self.0, &mut binder))? };
        NonNull::new(binder)
            .map(Binder)
            .ok_or_else(|| "Display token is missing".into())
    }

    fn array(&self, values: &mut Vec<i64>) -> Result<()> {
        unsafe extern "C" fn allocate(data: *mut c_void, len: i32, buffer: *mut *mut i64) -> bool {
            if !(0..=4096).contains(&len) {
                return false;
            }
            // array passes an exclusive Vec and Binder only writes len initialized elements.
            let values = unsafe { &mut *data.cast::<Vec<i64>>() };
            values.resize(len as usize, 0);
            unsafe { *buffer = values.as_mut_ptr() };
            true
        }
        unsafe {
            check(AParcel_readInt64Array(
                self.0,
                (values as *mut Vec<i64>).cast(),
                allocate,
            ))
        }
    }

    fn structure_end(&self) -> Result<i32> {
        if self.i32()? != 1 {
            return Err("Missing AIDL parcelable".into());
        }
        let start = self.position();
        let size = self.i32()?;
        let end = start.checked_add(size).filter(|_| size >= 4);
        end.filter(|end| *end <= unsafe { AParcel_getDataSize(self.0) })
            .ok_or_else(|| "Invalid AIDL parcelable size".into())
    }

    fn position(&self) -> i32 {
        unsafe { AParcel_getDataPosition(self.0) }
    }
}

pub struct Sampler {
    composer: Binder,
    token: Binder,
    buffer: Vec<i64>,
    histogram: Vec<i64>,
}

impl Sampler {
    pub fn open() -> Result<Self> {
        let composer = Binder::connect(c"SurfaceFlingerAIDL", c"android.gui.ISurfaceComposer")?;
        let token = composer.display()?;
        let reply = composer
            .aidl(SAMPLE_ATTRIBUTES, |p| unsafe {
                check(AParcel_writeStrongBinder(p.0, token.0.as_ptr()))
            })
            .map_err(|error| {
                format!("The display composer rejected the hardware histogram query ({error})")
            })?;
        let end = reply.structure_end()?;
        let format = reply.i32()?;
        let _dataspace = reply.i32()?;
        let components = reply.byte()?;
        if reply.position() > end || format != HSV_888 || components & HSV_VALUE == 0 {
            return Err("The display composer does not provide an HSV Value histogram".into());
        }
        Self::set_enabled(&composer, &token, true)
            .map_err(|error| format!("Display histogram could not be enabled ({error})"))?;
        Ok(Self {
            composer,
            token,
            buffer: Vec::new(),
            histogram: Vec::new(),
        })
    }

    fn set_enabled(composer: &Binder, token: &Binder, enable: bool) -> Result<()> {
        composer.aidl(ENABLE_SAMPLING, |p| unsafe {
            check(AParcel_writeStrongBinder(p.0, token.0.as_ptr()))?;
            check(AParcel_writeBool(p.0, enable))?;
            check(AParcel_writeByte(p.0, if enable { HSV_VALUE } else { 0 }))?;
            check(AParcel_writeInt64(
                p.0,
                if enable { SAMPLE_FRAMES } else { 0 },
            ))
        })?;
        Ok(())
    }

    pub fn sample(&mut self, timestamp: i64) -> Result<Option<f32>> {
        let reply = self
            .composer
            .aidl(DISPLAY_SAMPLE, |p| unsafe {
                check(AParcel_writeStrongBinder(p.0, self.token.0.as_ptr()))?;
                check(AParcel_writeInt64(p.0, SAMPLE_FRAMES))?;
                check(AParcel_writeInt64(p.0, timestamp))
            })
            .map_err(|error| format!("Display histogram read failed ({error})"))?;
        let end = reply.structure_end()?;
        let frames = reply.i64()?;
        reply.array(&mut self.buffer)?;
        reply.array(&mut self.buffer)?;
        reply.array(&mut self.histogram)?;
        reply.array(&mut self.buffer)?;
        if reply.position() > end {
            return Err("Truncated display histogram".into());
        }
        Ok(if frames > 0 {
            crate::tone::shadow_density(&self.histogram)
        } else {
            None
        })
    }
}

impl Drop for Sampler {
    fn drop(&mut self) {
        let _ = Self::set_enabled(&self.composer, &self.token, false);
    }
}

#[derive(Default)]
struct RegionUpdate {
    median: Mutex<Option<f32>>,
    changed: Condvar,
}

type RegionValue = Arc<RegionUpdate>;

pub struct RegionSampler {
    composer: Binder,
    token: Binder,
    listener: Binder,
    latest: RegionValue,
    bounds: [i32; 4],
    registered: bool,
}

impl RegionSampler {
    pub fn open() -> Result<Self> {
        let composer = Binder::connect(c"SurfaceFlingerAIDL", c"android.gui.ISurfaceComposer")?;
        let token = composer.display()?;
        let latest = Arc::new(RegionUpdate::default());
        let listener = Self::listener(&latest)?;
        let mut sampler = Self {
            composer,
            token,
            listener,
            latest,
            bounds: [0; 4],
            registered: false,
        };
        sampler.refresh_bounds()?;
        Ok(sampler)
    }

    fn listener(latest: &RegionValue) -> Result<Binder> {
        extern "C" fn create(data: *mut c_void) -> *mut c_void {
            data
        }
        extern "C" fn destroy(data: *mut c_void) {
            if !data.is_null() {
                // AIBinder_new owns the boxed Arc until the local binder is released.
                unsafe { drop(Box::from_raw(data.cast::<RegionValue>())) };
            }
        }
        extern "C" fn sample(
            binder: *mut c_void,
            code: u32,
            input: *const c_void,
            _: *mut c_void,
        ) -> c_int {
            if code != 1 {
                return -libc::EBADMSG;
            }
            let data = unsafe { AIBinder_getUserData(binder) }.cast::<RegionValue>();
            if data.is_null() {
                return -libc::EINVAL;
            }
            let mut median = 0.0;
            let status = unsafe { AParcel_readFloat(input, &mut median) };
            if status != 0 {
                return status;
            }
            if (0.0..=1.0).contains(&median) {
                // Binder guarantees that its user data outlives this callback.
                let update = unsafe { &*data };
                if let Ok(mut sample) = update.median.lock() {
                    *sample = Some(median);
                    update.changed.notify_one();
                }
            }
            0
        }

        static CLASS: OnceLock<usize> = OnceLock::new();
        let class = *CLASS.get_or_init(|| unsafe {
            AIBinder_Class_define(
                c"android.gui.IRegionSamplingListener".as_ptr(),
                create,
                destroy,
                sample,
            ) as usize
        }) as *mut c_void;
        if class.is_null() {
            return Err("Cannot create a region listener class".into());
        }
        let start = unsafe {
            libc::dlsym(
                libc::RTLD_DEFAULT,
                c"ABinderProcess_startThreadPool".as_ptr(),
            )
        };
        if start.is_null() {
            return Err("Android Binder callback threads are unavailable".into());
        }
        let start_pool: unsafe extern "C" fn() = unsafe { std::mem::transmute(start) };
        unsafe { start_pool() };
        let data = Box::into_raw(Box::new(Arc::clone(latest))).cast();
        let binder = unsafe { AIBinder_new(class, data) };
        NonNull::new(binder)
            .map(Binder)
            .ok_or_else(|| "Cannot create a region listener".into())
    }

    pub fn refresh_bounds(&mut self) -> Result<()> {
        let reply = self.composer.aidl(DISPLAY_STATE, |parcel| unsafe {
            check(AParcel_writeStrongBinder(parcel.0, self.token.0.as_ptr()))
        })?;
        let display_end = reply.structure_end()?;
        let _layer_stack = reply.i32()?;
        let _rotation = reply.i32()?;
        let size_end = reply.structure_end()?;
        let width = reply.i32()?;
        let height = reply.i32()?;
        if reply.position() > size_end
            || size_end > display_end
            || !(128..=16384).contains(&width)
            || !(128..=16384).contains(&height)
        {
            return Err("SurfaceFlinger returned invalid display dimensions".into());
        }
        // Read one coarse central median. Keep compositor work bounded on high-resolution panels.
        let edge = (width.min(height) / 3).clamp(128, 384);
        let left = (width - edge) / 2;
        let top = (height - edge) / 2;
        let bounds = [left, top, left + edge, top + edge];
        if self.registered && bounds == self.bounds {
            return Ok(());
        }
        self.unregister()?;
        if let Ok(mut value) = self.latest.median.lock() {
            *value = None;
        }
        self.composer
            .aidl(ADD_REGION_LISTENER, |parcel| unsafe {
                check(AParcel_writeInt32(parcel.0, 1))?;
                check(AParcel_writeInt32(parcel.0, 20))?;
                for value in bounds {
                    check(AParcel_writeInt32(parcel.0, value))?;
                }
                check(AParcel_writeStrongBinder(parcel.0, null_mut()))?;
                check(AParcel_writeStrongBinder(
                    parcel.0,
                    self.listener.0.as_ptr(),
                ))
            })
            .map_err(|error| format!("SurfaceFlinger rejected region sampling ({error})"))?;
        self.bounds = bounds;
        self.registered = true;
        Ok(())
    }

    pub fn sample(&self, timeout: Duration) -> Option<f32> {
        let sample = self.latest.median.lock().ok()?;
        let (mut sample, _) = self
            .latest
            .changed
            .wait_timeout_while(sample, timeout, |value| value.is_none())
            .ok()?;
        sample.take()
    }

    fn unregister(&mut self) -> Result<()> {
        if self.registered {
            self.composer
                .aidl(REMOVE_REGION_LISTENER, |parcel| unsafe {
                    check(AParcel_writeStrongBinder(
                        parcel.0,
                        self.listener.0.as_ptr(),
                    ))
                })?;
            self.registered = false;
        }
        Ok(())
    }
}

impl Drop for RegionSampler {
    fn drop(&mut self) {
        let _ = self.unregister();
    }
}

pub struct MatrixService(Binder);

impl MatrixService {
    pub fn open() -> Result<Self> {
        Binder::connect(c"SurfaceFlinger", c"android.ui.ISurfaceComposer").map(Self)
    }

    pub fn apply(&self, matrix: [f32; 16]) -> Result<()> {
        self.restore(Some(matrix))
    }

    pub fn restore(&self, matrix: Option<[f32; 16]>) -> Result<()> {
        self.0
            .call(CLIENT_MATRIX, |p| unsafe {
                check(AParcel_writeInt32(p.0, i32::from(matrix.is_some())))?;
                if let Some(matrix) = matrix {
                    for value in matrix {
                        check(AParcel_writeFloat(p.0, value))?;
                    }
                }
                Ok(())
            })
            .map_err(|error| format!("SurfaceFlinger rejected the adaptive matrix ({error})"))?;
        Ok(())
    }
}
