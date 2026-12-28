# ATEM DRP To Premiere Pro

![DRP Importer panel](Example.jpg)

Premiere Pro panel that converts a Blackmagic ATEM ISO recording (`.drp`) into a stacked-camera Premiere timeline.

## Install

Extract the whole folder first.

- **macOS:** double-click `DRP Importer.command`.
- **Windows:** double-click `DRP Importer.bat`.

Run the same file again to reinstall or uninstall.

## Use

Restart Premiere Pro, then open the panel: **Window -> Extensions -> DRP Importer**.

Drag a `.drp` file into the panel. The timeline is imported and opened in Premiere Pro.

## Credits

The `.drp` conversion logic in `drp_converter.js` is a JavaScript port of `drp_to_stacked_xml.py` from [faithncode/drp-trimmer](https://github.com/faithncode/drp-trimmer) (MIT License, Copyright (c) 2026 faithncode). See [`Third-Party-Notices.txt`](Third-Party-Notices.txt).

## License

MIT - see [`LICENSE`](LICENSE).
