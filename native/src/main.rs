#[cfg(target_os = "android")]
mod daemon;
#[cfg(target_os = "android")]
mod surface;
#[cfg(any(target_os = "android", test))]
mod tone;

fn main() -> std::process::ExitCode {
    #[cfg(target_os = "android")]
    return match daemon::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            println!("{error}");
            match error {
                surface::Error::SamplingUnavailable(_) => std::process::ExitCode::from(2),
                surface::Error::Operation(_) => std::process::ExitCode::FAILURE,
            }
        }
    };

    #[cfg(not(target_os = "android"))]
    {
        eprintln!("The CATM daemon requires Android.");
        std::process::ExitCode::FAILURE
    }
}
