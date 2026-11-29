import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export const PIXEL_ART_PROMPT = 'pixel_art_from_image';
/** Shown wherever the automatic import fails or is only approximate. */
export const PROMPT_TIP = `For a closer result, or a particular style, ask Claude to use the "${PIXEL_ART_PROMPT}" prompt `
  + `(in Claude Code: /mcp__ahpixeleditor__${PIXEL_ART_PROMPT}).`;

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

1. Look at the image first. Then try import_pixel_art on it once:
   - if the result is exact (it reports a detected grid) and fits the style, check render_preview and stop;
   - otherwise (an error, "approximate", or the style asks for something else) continue below.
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
   a muddy palette) with draw_pixels or draw_pixel_map, and say briefly what you changed.`,
      },
    }],
  }));
}
