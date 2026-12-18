# Visual & Image Generation Taste Guide (`TASTE-IMAGE.md`)

> Customize this file with your own brand palette, typography, and do/don't rules. GA reads it directly on GA's own quota whenever `profile="image"` is used.

## 1. Visual Direction (Example: Warm Paper Pop-Sticker)
- **Background**: Warm cream paper `#F7F2E8` or `#FFF9EE` with subtle tactile grain — high contrast and easy on the eyes.
- **Form**: Crisp dark-ink outlines (`#14284B` / `#2E241D`) with tangible sticker hard shadows and 1–2 restrained accent colors (`#5C6B47`, `#FF7A6B`, `#FFE84D`).
- **Anti-Slop Blacklist**: Avoid pure `#000000` neon cyan/purple cyberpunk clichés, generic glowing AI brains, and complex text inside diffusion models (use Python `PIL`/SVG with real system fonts for crisp diagrams or text overlays).

## 2. Native Tool & Aspect Ratio Notes
- Use built-in `image_gen:generate_image` (Nano Banana 2048px) and convert to `.png` via Cloud VM `PIL`, then save to local disk via `stage_for_device` + `client:write_to_file`.
- Native `aspect_ratio` enums include `1:1`, `3:4`, `4:3`, `9:16`, `16:9`, `21:9`; for ultra-wide banners (`5:2`, `2.35:1`), omit `aspect_ratio`, specify the ratio in the prompt, and crop cleanly with `PIL`.
