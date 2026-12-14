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
            std::process::ExitCode::FAILURE
        }
    };

    #[cfg(not(target_os = "android"))]
    {
        eprintln!("The CATM daemon requires Android.");
        std::process::ExitCode::FAILURE
    }
}
