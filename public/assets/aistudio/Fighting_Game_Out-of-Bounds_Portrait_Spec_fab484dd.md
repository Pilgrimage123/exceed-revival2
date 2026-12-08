# Fighting Game Character Select: Out-of-Bounds Portrait Component (React + Tailwind CSS)

## Objective
Build a reusable React + TypeScript character-select portrait card component (`FighterCard`) for a fighting game where the character's arms, weapons, hair, or upper body visually break out ("pop out") past the borders of a **portrait-oriented (`aspect-[3/4]`) selection frame**, while using **square (`1:1`) character artwork** with zero empty gaps inside the frame.

---

## Core Architecture & Layering Rules

### 1. Two-Layer Sandwich Stack
To allow limbs to extend past the frame without clipping while keeping the torso/background cleanly inside the box, render two identical-dimension (`1:1`) transparent PNG/WebP layers anchored to the exact same coordinate space:
1. **Outer Wrapper (`<button>`):** `position: relative; overflow: visible;` — Acts as the shared coordinate anchor and handles selection/hover states and `z-index` elevation (`hover:z-30`, `isSelected ? "z-20"`).
2. **Clipped Inner Frame (`<div>`):** `position: relative; width: 100%; height: 100%; overflow: hidden;` — Renders the card background, border, and the **Base Layer** (`baseSrc`: torso/body/effects that stay inside the box).
3. **Unclipped Overhang Layer (`<img>`):** `position: absolute; z-index: 10; pointer-events: none;` — Sits *outside* the `overflow: hidden` inner frame, rendering the **Overhang Layer** (`overhangSrc`: protruding fists, kicks, weapons, hair) with a directional `drop-shadow` for 2.5D depth.
4. **Nameplate Overlay (`<div>`):** `position: absolute; inset-x: 0; bottom: 0; z-index: 20;` — Anchored to the bottom inside the card width.

### 2. Fitting Square (`1:1`) Artwork into a Portrait (`3:4`) Frame Without Gaps
- **Never use `object-contain`** on square artwork inside a portrait container, as it shrinks the image to match the narrower width and leaves vertical gaps.
- **Size by height instead:** Set `height: 112%` (configurable via `zoomHeight`), `width: auto`, and **`max-width: none`** (required to override Tailwind CSS's default `img { max-width: 100% }` reset).
- **Anchor & Center:** Position both images with `position: absolute; bottom: 0; left: 50%;` and `transform: translateX(calc(-50% + panX))` with `transformOrigin: "bottom center"`.
- **Exact Sync:** Apply the exact same `artworkStyle` object (positioning, `height`, `maxWidth`, `transform`, and `transition`) to both `baseSrc` and `overhangSrc` so limbs never detach or drift from the body across screen sizes or hover animations.

---

## Component Specification (`FighterCard.tsx`)

```tsx
import React from "react";

export interface FighterCardProps {
  name: string;
  /** Square (1:1) transparent PNG/WebP of torso/body kept inside the frame */
  baseSrc: string;
  /** Square (1:1) transparent PNG/WebP (same canvas dimensions as baseSrc) of limbs/weapons breaking out */
  overhangSrc: string;
  isSelected?: boolean;
  /** Horizontal offset to center off-axis poses (e.g., "-6%" or "8%") */
  panX?: string;
  /** Height relative to portrait card height; >100% allows head/arms to clear top border */
  zoomHeight?: string;
  onSelect?: () => void;
}

export const FighterCard: React.FC<FighterCardProps> = ({
  name,
  baseSrc,
  overhangSrc,
  isSelected = false,
  panX = "0%",
  zoomHeight = "112%",
  onSelect,
}) => {
  const sharedArtworkStyle: React.CSSProperties = {
    height: zoomHeight,
    width: "auto",
    maxWidth: "none",
    transform: `translateX(calc(-50% + ${panX})) scale(${isSelected ? 1.06 : 1})`,
    transformOrigin: "bottom center",
    transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
  };

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={isSelected}
      className={`group relative aspect-[3/4] w-44 select-none overflow-visible focus:outline-none ${
        isSelected ? "z-20" : "hover:z-30 focus-visible:z-30"
      }`}
    >
      {/* 1. Clipped Portrait Frame (Background + Base Body) */}
      <div
        className={`relative h-full w-full overflow-hidden rounded-lg border-2 transition-colors ${
          isSelected
            ? "border-amber-400 bg-gradient-to-b from-amber-500/25 to-slate-900 shadow-[0_0_24px_rgba(251,191,36,0.45)]"
            : "border-slate-700 bg-gradient-to-b from-slate-800 to-slate-950 group-hover:border-slate-400"
        }`}
      >
        <img
          src={baseSrc}
          alt=""
          aria-hidden="true"
          style={sharedArtworkStyle}
          className="pointer-events-none absolute bottom-0 left-1/2"
        />
      </div>

      {/* 2. Unclipped Overhang Layer (Protruding Arms / Weapons / Hair) */}
      <img
        src={overhangSrc}
        alt={name}
        style={sharedArtworkStyle}
        className="pointer-events-none absolute bottom-0 left-1/2 z-10 drop-shadow-[0_8px_10px_rgba(0,0,0,0.7)]"
      />

      {/* 3. Fighter Nameplate */}
      <div className="absolute inset-x-0 bottom-0 z-20 rounded-b-md bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2.5 py-1.5 text-left">
        <span className="text-xs font-black uppercase tracking-wider text-white">
          {name}
        </span>
      </div>
    </button>
  );
};
```

---

## Grid & Asset Guidelines
1. **Canvas Alignment:** Export `baseSrc` and `overhangSrc` at the exact same square resolution (e.g., `1024x1024`) with the character's lower torso/waist flush against the bottom edge (`y = 1024`) so `bottom-0` leaves zero bottom gap.
2. **Grid Spacing:** Use generous spacing in the character roster grid (e.g., `gap-x-6 gap-y-10 pt-8`) so protruding arms and heads have breathing room and overlap cleanly onto neighboring cards without clipping at the container edge.
3. **Single-Layer Fallback:** If only a single flattened square PNG is available (no split `overhangSrc`), render a single `<img>` with `clip-path: inset(-35% 0px 0px 0px round 0px 0px 8px 8px)` to allow top breakouts while clipping left, right, and bottom edges.