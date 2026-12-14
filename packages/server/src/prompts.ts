import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export const PIXEL_ART_PROMPT = 'pixel_art_from_image';
export const IDEA_PROMPT = 'pixel_art_from_idea';
/** Shown wherever the automatic import fails or is only approximate. */
export const PROMPT_TIP = `For a closer result, or a particular style, ask Claude to use the "${PIXEL_ART_PROMPT}" prompt `
  + `(in Claude Code: /mcp__ahpixeleditor__${PIXEL_ART_PROMPT}).`;

/** How to word a prompt for an image model so its result imports cleanly. Shared by both prompts. */
const GENERATOR_TIPS = `Prompts for an image model (to edit a picture or make a new one), written as full sentences:
- an edit: "Keep the same character: face, hair, skin tone, pose, proportions and pixel-art style. Change only
  <what>, described in detail (cut, fabric, pattern, accessories)." A new picture: describe subject, pose,
  outfit and mood the same way, and name the style (e.g. "chibi pixel art, about 2.5 heads tall");
- "Pixel art with a crisp, even pixel grid, flat colours, no anti-aliasing, no blur, 16-32 colours";
- "Full body, centred, with a clear margin on every side; plain flat background in <a colour the subject does
  not use>, no ground shadow, no text". A white shirt on a white background, or a shadow on the floor, is
  what the background removal of import_pixel_art gets wrong;
- generate it large and download the full-size PNG: a small preview or a JPEG blurs the pixel grid (the import
  becomes "approximate") and leaves a halo of background colour round the figure. import_pixel_art finds the
  pixel grid and reduces it. If an edit drifts (new face, other
  style), ask again with the same keep-list rather than fixing it by hand;
- Stable Diffusion and SDXL models (also local pixel-art checkpoints) read only about the first 75 word
  pieces (tokens) of a prompt and drop the rest: a long prompt loses its later details (a held drink, a sarong colour,
  a hand gesture). For them write a short prompt with the subject, the held item and the pose first, put
  "scenery, background, sky, ground, extra objects" in the negative prompt (they otherwise paint a whole
  scene), and expect to fix or redraw details they miss. Gemini and similar models follow long prompts.`;

/** Link each keyword of the request to a concrete picture, and ask instead of guessing. Shared by both prompts. */
const KEYWORDS_STEP = `Before drawing, link each keyword of the request (outfit, style, place, creature, era, game genre)
to a concrete picture: what it looks like (garments and cuts, materials, colours, patterns, accessories, shapes).
- References are optional. Use a kit or a library sprite only when the request fits it (a kit character, a
  keyword that names a link) or the user asks for it; otherwise draw freely and treat matching links as
  inspiration for the look, not a template to copy.
- Look it up first: call list_keywords with the request (or with each keyword). A saved link is the user's own
  earlier answer: use its description, and look at its image if it has one.
- The user's own links show their taste: call list_keywords with mine true once and look at a few of their
  sprites (size, palette, outline, shading, proportions). Draw in that style unless the request asks otherwise.
- A phrase in this request wins over a saved link ("bali outfit, traditional this time").
- Ask the user only when a keyword has no saved link and more than one reading (or you do not know it well), or
  when several saved links match and the request does not say which. Show the readings as short options and ask
  for a reference image (a path) or a few words. Example: "Bali outfit" can be traditional (white lace kebaya,
  kamen wrap to the ankles, sash, frangipani) or resort wear (crochet top, printed sarong, round rattan bag,
  sandals). Go on with your own choice only if the user says so.
- A link with a sprite path is exact pixel data, better than a picture. Save your work first (load replaces the
  sprite and clears undo), then load the sprite and read it with get_pixels and get_sprite_info: copy its shapes,
  measure its proportions, or recolour it by remapping palette indexes.
- A "(kit)" link explains how to assemble a character from a base and parts; put parts on with paste_sprite.
- When the user answers, or approves a result, offer once to save it with link_keyword: a short keyword (the
  reading in brackets when the word has several, e.g. "bali outfit (resort)"), the concrete description, the
  image path if they gave one, and for an approved result a sprite link (save it, then pass that .json path as
  sprite). Save only if they agree; the library stays on this computer.`;

/** How to draw by hand, so the sprite does not come out flat or lopsided. Shared by both prompts. */
const HAND_DRAWING = `Drawing by hand:
- Method by size: up to about 40 px a text grid (draw_pixel_map) is fine. From about 40 px up, set the palette
  first (set_palette; it is refused while the user has selected an area, then use the existing slots), then
  build the sprite with draw_regions: shapes plus a ramp of palette indexes per material (it shades by form,
  outlines and mirrors for you), mirror for symmetric subjects including front-view characters, and details for
  eyes and small marks. Then fix by hand with draw_pixels or draw_pixel_map. Use a throwaway script only for
  what regions cannot express.
- Silhouette first: the shape alone must say what it is. Vary repeated parts (hair locks, spikes, leaves) in size
  and spacing; no stamped copies.
- Mirror whatever is symmetric: a front-view character's head, face, eyes and body, items, icons. Draw the
  lit half and mirror it in code (draw_regions has a mirror option; hand-typed rows drift), then break the
  symmetry with what differs between the sides (hair parting, a held item, a turned pose); light from one side.
- Each material gets a ramp of 3-5 shades; every pixel takes one of them (never mix a colour between two shades).
  Hue-shift it: darks cooler, lights warmer, most saturated in the middle. Every material's darkest shade sits
  near one shared cool near-black (not #000000), so the darks tie the materials together. No pure black-and-white,
  console or rainbow palettes unless the brief or image asks for them.
- A material's own darkest shade is its outline, unless the style asks for a dark outline. Effects, ground and
  sky get no outline. Shiny materials (metal, glass, gems) get a specular highlight on the lit side.
- Shade by form: not one even gradient across a part (diagonal bands), not a pillow (each shape dark at the rim and
  light in the middle), and no tone bands that trace the outline. Break up big areas with a few clusters one shade
  lighter or darker, not scattered noise; no large flat fills. Dither only where two shades meet, never a surface.
- Draw marks as groups and runs of 2-3 px (a crack steps down in 2 px runs, not a one-pixel diagonal); a 1 px
  line only when continuous (a strap, a straw); single pixels only for points of light (eye glints, stars) and a
  nose dot. Curves are even pixel steps. Main parts (limbs, handles, blades) are at least 3 px thick.
- render_preview after each big step. Before the final render_preview run check_sprite (with mirror for symmetric
  subjects) and fix what it reports that is not deliberate. This counts toward the one or two fix passes, then
  stop: more redraws are not better.`;

/**
 * The skill-like fallback for importing an image: Claude recreates it with the normal drawing tools,
 * in the style the user asks for. Prompt arguments are strings (MCP), so everything here is text.
 */
export function addPrompts(server: McpServer): void {
  server.registerPrompt(PIXEL_ART_PROMPT, {
    title: 'Recreate an image as pixel art',
    description: 'Turn an image (pixel art, a drawing or a photo) into pixel art in ahpixeleditor, in a style you describe. '
      + 'Use it when Import pixel art / import_pixel_art does not give the result you want.',
    argsSchema: {
      image: z.string().describe('path to the image file'),
      style: z.string().optional().describe('e.g. "16-bit RPG sprite, 32x32, 16 colours, dark outline, no dithering"'),
    },
  }, ({ image, style }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Recreate this image as pixel art in ahpixeleditor: ${image}
Style: ${style?.trim() || 'match the image as closely as possible (same size and colours if it already is pixel art)'}

${KEYWORDS_STEP}

1. Look at the image first. Then try import_pixel_art on it once:
   - if the result is exact (it reports a grid, even or uneven) and fits the style, check render_preview and stop;
   - if it is "approximate" (an illustration or photo) and the style does not ask for a different size or
     look, the import is usually the best base: it keeps far more detail than drawing by hand. Clean it up
     instead of redrawing: import it again with cleanup true (it clears a light grey halo on the outer edge
     and lone pixels, and recolours odd single pixels), then fix by hand what is left: set stray odd-coloured pixels to their surroundings, clear a halo of background-
     coloured pixels on the outer edge (keep thin light details such as a straw), draw near-duplicate colours
     with one colour, close breaks in the outline, redraw smeared eyes, thicken thin parts. To change
     colours or clothes (black hair, a jacket, jeans), remap each area's shades onto a new ramp by
     brightness so the shading stays, and redraw shapes only where the outfit needs it (jeans cover the
     shins). Work by area, not with set_palette_color: areas often share palette colours (a grey shirt and
     a steel sword). Before editing, render a colour-coded map of your areas and check it: neighbouring
     parts in the same colour (a navy bag on a navy skirt) need a boundary you choose by hand. When you
     remove or swap a held item, its area is only the item: the hand, fingers, outline and sleeve around
     it stay. Afterwards check that both hands and arms are still whole.
     Check for holes first: removing the background also removes light parts that touch it (a white
     sleeve, a pale shirt edge) and can leave a grey shadow strip. A hole is easy to miss in a preview
     shown on a light page, so look for "." gaps inside the outline with get_pixels (it reads palettes of up
     to 61 colours; import with maxColors 40 or less), and rebuild them (or re-import with
     removeBackground false). For edits of thousands of pixels, save the sprite, apply the edit to the
     saved file with a script and load it back: exact, but it clears undo, so keep the original file.
     Check render_preview and stop;
   - for a big change (a new outfit, pose or design) an image model that edits pictures (e.g. Gemini, or a
     local Stable Diffusion) does better than recolouring pixels: it keeps the face, hair and pose but
     redraws the clothes with real folds, cuts and patterns, while a recolour stays locked to the old shapes.
     If you cannot run one yourself, offer the user a ready-to-paste edit prompt (see the end), then import
     its result and clean it up as above. Recolour by hand only for small changes;
   - if the user wants your own redraw that stays close to the image (a paint-over): keep the imported
     layout, map its colours onto your own ramps (about 20-28 colours: skin, hair, each garment, metal), turn
     lone odd pixels into the colour around them, put a solid outline round the silhouette but leave 1 px
     details (a straw, a strap) in their colour, then draw it with draw_pixel_map. Say that the layout is
     traced from the reference;
   - otherwise (an error, or the style asks for another size or look) continue below.

${HAND_DRAWING}

2. Decide from the style: sprite width and height (at most 256; small sprites read best at 16-64),
   the number of colours, outline (none / dark / coloured), shading (flat, 2-3 tones, dithering) and
   whether the background should be transparent. If the style does not say, choose what suits the image
   and say what you chose.
3. If the image already is pixel art, write a small throwaway script outside this project (Python with
   Pillow is fine) that finds the pixel grid (how many image pixels make one art pixel; runs of one
   colour are whole multiples of it), takes the most common colour per cell, makes a plain background
   transparent, and prints the size, the palette as #rrggbb and the rows as a text grid ("." = transparent).
   If it is not pixel art, design the sprite yourself at the chosen size: block in the silhouette and
   main colour areas from the image, then add the outline, shading and highlights the style asks for.
   A script may help you sample colours or shapes, but the pixels are your design.
4. Draw it with the tools: create_sprite(width, height, palette) with the chosen palette (index 0 is
   transparent), add_layer with a name, then draw_pixel_map in bands of about 12 rows, top to bottom,
   so each band is one undo step.
5. Check render_preview against the image and the style. Fix what differs (wrong pixels, lost details,
   a muddy palette) with draw_pixels or draw_pixel_map, and say briefly what you changed.

${GENERATOR_TIPS}`,
      },
    }],
  }));

  server.registerPrompt(IDEA_PROMPT, {
    title: 'Draw pixel art from a short idea',
    description: 'Turn a few words ("farm with tiny house") into a full pixel-art brief, using what makes that '
      + 'kind of pixel art popular and good-looking, then draw it in ahpixeleditor.',
    argsSchema: {
      idea: z.string().describe('what to draw, e.g. "farm with tiny house"'),
      style: z.string().optional().describe('optional wishes, e.g. "32x32 icon", "night", "16 colours", "side view"'),
      reference: z.string().optional().describe('optional image path whose style to match, or keywords linked to '
        + 'images: "bali outfit: C:/ref/bali.png; hair: C:/ref/hair.png"'),
    },
  }, ({ idea, style, reference }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Draw this as pixel art in ahpixeleditor: ${idea}
${style?.trim() ? `My wishes (these win over anything you add): ${style.trim()}` : 'No other wishes: choose what looks best.'}

${KEYWORDS_STEP}

Limits: hand-drawn pixels will look simpler than Gemini or OpenAI images, which come from image models. For a
detailed character or illustration, offer the image-model route and import first: if one is available
(you can run it, or the user can), write its prompt (see the end), then import the result with import_pixel_art
(cleanup true) and clean it up as in step 4. Drawing by hand suits icons, items, tiles, animations, effects and simple sprites up to
about 40 px, or when the user prefers it.
${reference?.trim() ? `Reference image: ${reference.trim()}
If it links keywords to images ("keyword: path; ..."), use each image only for its keyword (its look, not its whole picture).
Offer to save these pairs with link_keyword (keyword, what the image shows for it, the image path); save only if the user agrees.
If it shows the subject itself (the user wants this picture as pixel art), do not draw from scratch: run
import_pixel_art on it (maxColors about 24-32), then clean the result up as in step 4 and stop there.
Otherwise it is a style reference. Measure it rather than guess: import it once, read it with get_pixels and
note the size, head-to-body ratio, eye size in pixels, outline weight and colour (inside lines too), tones per
material, how hair, eyes and hands are drawn, and the colour count. Follow these over the defaults below, then
create your own sprite (create_sprite replaces the import). Draw the requested subject in that style; do not
copy the reference's own character or scene.
` : ''}
1. Expand the idea into a brief, the way a skilled pixel artist would. Use what is popular and well liked
   in pixel art for this kind of subject today (common views, palettes, moods and details people love
   for it); if you can search the web, a quick look at current trends for it is welcome. Keep it original:
   genre conventions are fine, copying a particular game's characters, art or look is not. If the idea names
   a game or franchise style, draw an original design from the shared conventions behind it (e.g. chibi
   proportions, class outfits) and say so in the brief. Decide:
   - kind: an object or character (one subject, transparent background); a few objects (one composition:
     overlap them a little, the main one in front, same view and light, like an item icon); a scene (a place,
     filled edge to edge); or an animation (an action, e.g. a chest opening, a walk cycle) or game effect
     (a slash, explosion, spell), drawn as frames;
   - view: places such as a farm, village or garden look best in 3/4 top-down (fronts of buildings visible,
     ground seen from above); landscapes and skylines in side view; buildings and rooms also suit isometric.
     Every object follows the same view and the same light direction;
   - size (at most 256x256): icons and characters 16-48; scenes need room for detail, 128-256 wide
     (e.g. 192x108 or 256x144); effects 32-64, with the canvas fitted to the effect's shape; mood (time of
     day, season, weather);
   - frames, for animations and effects: 3-8 frames, each with a duration in ms. An action keeps the same
     design, palette, outline and anchor (parts that do not move stay on the same pixels), and puts the
     change in key poses (closed, lifting, open, glowing). An effect reads as anticipation (a small spark),
     a fast swipe, the full impact (brightest, largest), then breaking up and fading (embers, smoke); short
     frames for the fast part (40-70 ms), longer for the hold and the fade (80-150 ms). Effects have a bright
     leading edge (white, then yellow, orange, red, dark red at the tips) and no outline;
   - layout, for scenes: a focal point (e.g. the house), a frame around the edges (a tree line, hills,
     water) so the scene feels like a world that goes on, and paths or rivers that lead the eye between
     small story spots. Every area has a purpose; detail is densest near the focal point, quieter at the edges;
   - details: 3-6 for an object, 15-30 small props for a scene, grouped into story spots instead of spread
     evenly (for a farm: a house with a smoking chimney, varied crop beds with a scarecrow, a fenced pen with
     animals, a barn and silo, a well, barrels, crates and a cart, a pond with a small bridge, a farmer and a dog).
     Include signs of life: animals, a figure, smoke, ripples, flowers;
   - palette: 16-32 colours (ramps as in "Drawing by hand"; one or two
     saturated accents such as a red roof or an autumn tree), index 0 is transparent; shading (flat, cel, dithering).
   Show the brief as a short list before drawing, then go on without waiting.
2. Plan the pixels before drawing. For a scene from about 40 px up, a small throwaway script outside this
   project helps: draw a rough zone map first (paths, fields, buildings, water, tree border), then reusable
   stamps (a tree, a crop, a crate) placed with small variations, and print the rows per layer. A character or
   object of that size uses draw_regions (see Drawing by hand). Craft rules:
   - surfaces get texture in repeated clusters, not random noise: roof tiles, wood planks, stone, crop rows,
     grass tufts, leaf clusters;
   - tree canopies are a few overlapping round clumps with 3-4 shades (dark base, mid, a lit top on the light
     side), a few stray leaf pixels at the edge, trunk and roots below; vary size, shape and species;
   - ground and sky get no outline;
   - a cast shadow only for things standing on the ground: thin (1-2 rows, narrower than the object) and on the
     side away from the light. Icons, floating items and effects get no shadow (it reads as an underline);
   - silhouettes taper cleanly: a pine narrows evenly to its tip, a notch near the top reads as a cross;
   - a character drawn by hand needs, decided before the pixels: an action with a prop that tells a small
     story (writing in a notebook, sipping coffee), not just standing; natural limbs within the chibi ratio
     (slim tapered arms and legs, one knee bent, small feet, hands that hold something); an expressive face
     (an open smile or a look, eyebrows, a nose dot, an ear, blush ovals); and 3-6 small details that fit the
     role (a pen in the shirt pocket, a wristwatch, an ID badge, a ribbon tie, tights). Plain cylinders for
     limbs and a closed straight face are what make a sprite look stiff;
   - characters: give them a pose with energy (a lunge, a swing, aiming) along a clear action line, in 3/4
     or side view, not a stiff front view, unless asked. What makes a character readable is its silhouette:
     hair, headwear and the held item; make the item big and distinct (a giant sword, a staff taller than the
     character). A set of characters shares one base body, size, palette and light;
   - anime chibi (as in many side-scrolling MMOs), about 96-100 px tall: the head is half the height or
     more; hair is big pointed clumps, mostly a dark base with a few bright shards of shine, each clump
     split from the next by a near-black line; bangs fall over the face. Eyes about 10x8 px: a 2-3 px dark
     upper lash line, an iris in 4-5 tones darker at the top, white catchlights, eyebrows; a tiny mouth,
     small hands. A 1-2 px near-black outline around everything and between parts; skin mostly flat and
     light with one shadow band under the hair; 3-5 tones for hair, cloth and metal. Parts that touch need
     different colours (an armoured arm over a steel blade reads as one shape: give the arm a sleeve or trim);
   - glows on a white or light background need a coloured halo (light cyan, green, gold); white vanishes there, so an effect's white core needs a coloured edge around it.
3. Draw it with the tools: create_sprite(width, height, palette), then one layer per depth with add_layer
   (e.g. "ground", "paths", "water", "buildings", "props", "trees"). Block in large shapes first (rect, fill),
   then draw_pixel_map in bands of 12-24 rows, top to bottom, so each band is one undo step; a small sprite
   or one frame can be a single call. All rows in one draw_pixel_map call must be the same length: crop each
   call to the part that has pixels (set x, y to its corner) to keep rows short, and fill big flat areas such
   as sky with rect instead of long rows. For frames: add_frame (with its duration) and draw_pixel_map with
   the frame number.
4. Check render_preview at full size and zoomed out (scale 1-2); for frames, render_preview each one
   (select_frame), or export_sprite_sheet and open the file if you can read local files. Look for what pixel artists fix: unreadable silhouettes, stray single pixels
   (noise), busy patterns that compete with the focal point, jaggy lines, muddy or too many similar colours,
   flat areas with no light, empty areas with no purpose, objects in a different view or light, shadows that
   look like bars, and frames that jump or change design. After an import (cleanup true does the first two
   of these automatically), also: single stray pixels of an
   odd colour inside flat areas (set them to the surrounding colour), a halo of background-coloured pixels on
   the outer edge (clear them, but keep thin light details such as a straw), near-duplicate colours (draw them with
   one of the two), breaks in the outline, smeared eyes (redraw them cleanly), and thin parts that vanished
   (thicken a sword or staff to 3-5 px). Fix them with draw_pixels or draw_pixel_map, check again, and say
   briefly what you changed.

${HAND_DRAWING}

${GENERATOR_TIPS}`,
      },
    }],
  }));
}
