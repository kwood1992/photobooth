# photobooth

## Watched folder

Images dropped into the watched folder are ingested into the gallery automatically. The folder is chosen in this order:

1. `watchedFolder` in the app config (`booth.json`)
2. the `PHOTOBOOTH_WATCH_DIR` environment variable
3. `~/Pictures/Photobooth` (created if missing)

JPEG, PNG, TIFF, HEIC and WebP files are supported. Duplicate file contents (by SHA-256) are ignored.
