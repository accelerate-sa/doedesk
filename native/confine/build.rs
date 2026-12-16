fn main() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("PROFILE").as_deref() == Ok("release")
        && std::env::var("DEBUG").as_deref() == Ok("false")
    {
        // Link timestamps and per-build PDB IDs would invalidate cached Windows signatures.
        println!("cargo:rustc-link-arg=/Brepro");
        println!("cargo:rustc-link-arg=/DEBUG:NONE");
    }
}
