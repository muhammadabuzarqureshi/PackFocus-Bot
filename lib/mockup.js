// Builds packaging mockups: Gemini image models when available, otherwise a drawing made here.
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { geminiAI } = require('./ai');
const { env, toLine, escapeHtml } = require('./util');

const IMAGE_MODELS = [...new Set([
  env('GEMINI_IMAGE_MODEL', 'gemini-3.1-flash-lite-image'),
  'gemini-nano-banana-3'
])];

const PRINT_STYLES = {
  'logo-front': 'with the logo prominently printed on the front face of the box',
  'logo-top': 'with the logo printed centered on the top lid of the box',
  'logo-full-face': 'with the logo scaled up to fill the entire front face of the box edge to edge',
  'full-pattern': 'with the logo repeated as a small tiled pattern covering all visible sides of the box, like a luxury monogram pattern',
  'full-artwork': 'with a fully custom printed artistic design covering all visible sides of the box in a premium wrap-around print',
  'full-print': 'with a fully printed all-over pattern/design covering all visible sides of the box',
  'logo-text': 'with the logo and company name text printed on the front face of the box',
  'minimal': 'with a small, minimalist logo subtly placed in the lower-right corner of the front face'
};

// Turns whatever the visitor sent into safe values.
function cleanSpecs(specs) {
  const input = specs && typeof specs === 'object' ? specs : {};
  const size = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(Math.min(Math.max(number, 0.5), 100) * 100) / 100 : fallback;
  };
  return {
    width: size(input.width, 6),
    height: size(input.height, 6),
    depth: size(input.depth, 4),
    color: /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(input.color) ? input.color.toLowerCase() : 'kraft',
    material: toLine(input.material, 60),
    printStyle: Object.hasOwn(PRINT_STYLES, input.printStyle) ? input.printStyle : 'logo-front'
  };
}

async function drawCardboardMockup(logo, productType, specs) {
  const width = 512;
  const height = 512;
  
  const { width: boxW, height: boxH, depth: boxD, color: boxColor } = specs;

  // Scale the box to fit below the blueprint card that is added later (it ends at y = 206).
  const scale = Math.min(400 / boxW, 250 / boxH);
  const rectW = Math.max(24, Math.round(boxW * scale));
  const rectH = Math.max(24, Math.round(boxH * scale));
  const rx = Math.round((width - rectW) / 2);
  const ry = 220 + Math.round((250 - rectH) / 2);

  let fillDef = '';
  let fillAttr = '';
  
  if (boxColor === 'kraft') {
    fillDef = `
      <linearGradient id="cardboard" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#E5C299" />
        <stop offset="50%" stop-color="#D4AE85" />
        <stop offset="100%" stop-color="#C29D74" />
      </linearGradient>
    `;
    fillAttr = 'url(#cardboard)';
  } else {
    // Shade color function
    const shade = (hex, pct) => {
      let c = hex.replace(/^\s*#|\s*$/g, '');
      if (c.length === 3) c = c.replace(/(.)/g, '$1$1');
      let r = Math.round(parseInt(c.substr(0, 2), 16) * pct);
      let g = Math.round(parseInt(c.substr(2, 2), 16) * pct);
      let b = Math.round(parseInt(c.substr(4, 2), 16) * pct);
      return `#${r.toString(16).padStart(2,'0')}${g.toString(16).padStart(2,'0')}${b.toString(16).padStart(2,'0')}`;
    };
    fillDef = `
      <linearGradient id="customColorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${boxColor}" />
        <stop offset="100%" stop-color="${shade(boxColor, 0.85)}" />
      </linearGradient>
    `;
    fillAttr = 'url(#customColorGrad)';
  }
  
  const strokeColor = boxColor === 'kraft' ? '#b08a60' : 'rgba(0,0,0,0.15)';
  const labelColor = '#6b7280';
  const scoreOffset = Math.min(25, Math.round(Math.min(rectW, rectH) * 0.15));
  
  const svgTemplate = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        ${fillDef}
        <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="8" stdDeviation="12" flood-opacity="0.15"/>
        </filter>
      </defs>
      <rect width="100%" height="100%" fill="#f3f4f6"/>
      <g filter="url(#shadow)">
        <rect x="${rx}" y="${ry}" width="${rectW}" height="${rectH}" rx="12" fill="${fillAttr}"/>
      </g>
      <line x1="${rx}" y1="${ry + scoreOffset}" x2="${rx + rectW}" y2="${ry + scoreOffset}" stroke="${strokeColor}" stroke-width="1.2" stroke-dasharray="3 3"/>
      <line x1="${rx}" y1="${ry + rectH - scoreOffset}" x2="${rx + rectW}" y2="${ry + rectH - scoreOffset}" stroke="${strokeColor}" stroke-width="1.2" stroke-dasharray="3 3"/>
      <line x1="${rx + scoreOffset}" y1="${ry}" x2="${rx + scoreOffset}" y2="${ry + rectH}" stroke="${strokeColor}" stroke-width="1.2" stroke-dasharray="3 3"/>
      <line x1="${rx + rectW - scoreOffset}" y1="${ry}" x2="${rx + rectW - scoreOffset}" y2="${ry + rectH}" stroke="${strokeColor}" stroke-width="1.2" stroke-dasharray="3 3"/>
      <text x="256" y="${Math.min(ry + rectH + 14, 482)}" font-family="sans-serif" font-size="10" font-weight="600" fill="${labelColor}" letter-spacing="1.5" text-anchor="middle">
        ${escapeHtml(productType.toUpperCase())} - ${boxW}"x${boxD}"x${boxH}"
      </text>
    </svg>
  `;

  const fallbackBuffer = Buffer.from(svgTemplate);
  
  // Calculate relative logo resize size (approx 45% of min rectangle size)
  const maxLogoSize = Math.max(20, Math.round(Math.min(rectW, rectH) * 0.5));
  const logoBuffer = await sharp(logo)
    .resize(maxLogoSize, maxLogoSize, { fit: 'inside' })
    .png()
    .toBuffer({ resolveWithObject: true });

  const blendMode = boxColor === 'kraft' || boxColor === '#ffffff' ? 'multiply' : 'over';

  return sharp(fallbackBuffer)
    .composite([{
      input: logoBuffer.data,
      left: Math.round((width - logoBuffer.info.width) / 2),
      top: Math.round(ry + (rectH - logoBuffer.info.height) / 2),
      blend: blendMode
    }])
    .png()
    .toBuffer();
}

async function addMockupOverlays(image, { width: boxW, height: boxH, depth: boxD }) {
  try {
    const metadata = await sharp(image).metadata();
    const width = metadata.width || 800;
    const height = metadata.height || 800;

    const footerText = `Mockup only. Our team will contact you to confirm the final design.`;

    // Calculate relative scaling parameters based on mockup resolution
    const fontSizeFooter = Math.max(10, Math.round(width * 0.015)); // ~15px for 1024px
    const footerHeight = Math.round(height * 0.05); // ~50px for 1024px

    const svgOverlay = `
      <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <style>
          .footer-bg { fill: rgba(26, 26, 46, 0.9); }
          .footer-text { fill: #ffffff; font-family: 'Inter', -apple-system, sans-serif; font-size: ${fontSizeFooter}px; font-weight: 500; text-anchor: middle; }
        </style>
        
        <!-- AutoCAD-style Blueprint Card in top-left corner -->
        <g transform="translate(16, 16)">
          <!-- Blueprint Card Background -->
          <rect x="0" y="0" width="240" height="190" fill="rgba(15, 23, 42, 0.92)" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1.5" rx="8" />
          
          <!-- Title -->
          <text x="120" y="24" fill="#38bdf8" font-family="'Inter', -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="1" text-anchor="middle">CAD BLUEPRINT SPEC</text>
          
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 2 L 10 5 L 0 8 z" fill="#38bdf8" />
            </marker>
          </defs>

          <!-- Isometric Box Wireframe -->
          <!-- Visible Box Edges -->
          <path d="M 120 135 L 70 112 L 70 72 L 120 95 L 120 135 Z" stroke="#38bdf8" stroke-width="1.2" fill="none" />
          <path d="M 120 135 L 170 112 L 170 72 L 120 95 Z" stroke="#38bdf8" stroke-width="1.2" fill="none" />
          <path d="M 70 72 L 120 52 L 170 72 L 120 95 Z" stroke="#38bdf8" stroke-width="1.2" fill="none" />

          <!-- AutoCAD Style Extension & Dimension Lines -->
          
          <!-- 1. Height (H) Dimension (along left vertical edge) -->
          <!-- Extension lines -->
          <line x1="68" y1="72" x2="48" y2="72" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <line x1="68" y1="112" x2="48" y2="112" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <!-- Dimension line with arrows -->
          <line x1="52" y1="75" x2="52" y2="109" stroke="#38bdf8" stroke-width="1" marker-start="url(#arrow)" marker-end="url(#arrow)" />
          <!-- Label -->
          <text x="42" y="96" fill="#38bdf8" font-family="'Inter', -apple-system, sans-serif" font-size="10" font-weight="700" text-anchor="end">${boxH}" (H)</text>

          <!-- 2. Width (W) Dimension (along bottom-left edge) -->
          <!-- Extension lines -->
          <line x1="70" y1="114" x2="57" y2="131" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <line x1="118" y1="137" x2="105" y2="154" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <!-- Dimension line with arrows -->
          <line x1="61" y1="129" x2="101" y2="149" stroke="#38bdf8" stroke-width="1" marker-start="url(#arrow)" marker-end="url(#arrow)" />
          <!-- Label -->
          <text x="76" y="147" fill="#38bdf8" font-family="'Inter', -apple-system, sans-serif" font-size="10" font-weight="700" text-anchor="middle" transform="rotate(25, 76, 147)">${boxW}" (W)</text>

          <!-- 3. Depth (D) Dimension (along bottom-right edge) -->
          <!-- Extension lines -->
          <line x1="170" y1="114" x2="183" y2="131" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <line x1="122" y1="137" x2="135" y2="154" stroke="rgba(56, 189, 248, 0.4)" stroke-width="1" />
          <!-- Dimension line with arrows -->
          <line x1="179" y1="129" x2="139" y2="149" stroke="#38bdf8" stroke-width="1" marker-start="url(#arrow)" marker-end="url(#arrow)" />
          <!-- Label -->
          <text x="162" y="147" fill="#38bdf8" font-family="'Inter', -apple-system, sans-serif" font-size="10" font-weight="700" text-anchor="middle" transform="rotate(-25, 162, 147)">${boxD}" (D)</text>
        </g>

        <!-- Disclaimer Bottom Footer Banner -->
        <rect x="0" y="${height - footerHeight}" width="${width}" height="${footerHeight}" class="footer-bg" />
        <text x="${width / 2}" y="${height - footerHeight/2 + fontSizeFooter/3}" class="footer-text">${footerText}</text>
      </svg>
    `;

    let logoOverlay = null;
    const logoPath = path.join(__dirname, '..', 'public', 'achivex_logo.png');
    if (fs.existsSync(logoPath)) {
      const logoHeight = Math.round(height * 0.08); // ~64px for 800px mockup
      const resizedLogo = await sharp(logoPath)
        .resize({ height: logoHeight })
        .toBuffer({ resolveWithObject: true });
      
      logoOverlay = {
        input: resizedLogo.data,
        top: 20,
        left: width - resizedLogo.info.width - 20
      };
    }

    const compositeLayers = [{ input: Buffer.from(svgOverlay), top: 0, left: 0 }];
    if (logoOverlay) {
      compositeLayers.push(logoOverlay);
    }

    return await sharp(image).composite(compositeLayers).png().toBuffer();
  } catch (err) {
    console.error('Could not add the mockup labels:', err.message);
    return image;
  }
}

async function askForImage(logo, prompt) {
  for (const model of IMAGE_MODELS) {
    try {
      const response = await geminiAI.models.generateContent({
        model,
        contents: [{
          role: 'user',
          parts: [{ text: prompt }, { inlineData: { mimeType: 'image/png', data: logo.toString('base64') } }]
        }],
        config: { responseModalities: ['TEXT', 'IMAGE'] }
      });
      const parts = response.candidates?.[0]?.content?.parts || [];
      const image = parts.find(part => part.inlineData?.mimeType?.startsWith('image/'));
      if (image) return await sharp(Buffer.from(image.inlineData.data, 'base64')).png().toBuffer();
      console.warn(`${model} returned no image.`);
    } catch (err) {
      console.warn(`${model} failed: ${err.message?.slice(0, 200)}`);
    }
  }
  return null;
}

// logo: PNG buffer, specs: result of cleanSpecs. Returns { image, usedAI }.
async function createMockup(logo, productType, specs, styleNotes) {
  const { width, height, depth, color, material, printStyle } = specs;
  const materialLabel = material || (color === 'kraft' ? 'natural kraft brown cardboard' : color);
  let printDesc = PRINT_STYLES[printStyle];

  const instructionsLower = (styleNotes || '').toLowerCase();
  const isGold = instructionsLower.includes('gold foil') || instructionsLower.includes('gold logo') || instructionsLower.includes('golden logo') || instructionsLower.includes('gold print') || instructionsLower.includes('gold engraved');
  const isSilver = instructionsLower.includes('silver foil') || instructionsLower.includes('silver logo') || instructionsLower.includes('silvered logo') || instructionsLower.includes('silver print') || instructionsLower.includes('silver engraved');
  const isWhite = instructionsLower.includes('white logo') || instructionsLower.includes('white print');
  const isBlack = instructionsLower.includes('black logo') || instructionsLower.includes('black print');

  let tinted = logo;
  if (isGold) {
    tinted = await sharp(logo).tint({ r: 218, g: 165, b: 32 }).png().toBuffer();
    printDesc += ' rendered as a metallic gold foil stamp embossed onto the box surface';
  } else if (isSilver) {
    tinted = await sharp(logo).tint({ r: 192, g: 192, b: 192 }).png().toBuffer();
    printDesc += ' rendered as a metallic silver foil stamp embossed onto the box surface';
  } else if (isWhite) {
    printDesc += ' printed in solid white';
  } else if (isBlack) {
    printDesc += ' printed in solid black';
  }

  let image = null;
  if (geminiAI) {
    image = await askForImage(tinted, `Generate a photorealistic product image of a premium custom ${materialLabel} ${productType} packaging box.
The box is ${width} inches long, ${depth} inches wide and ${height} inches tall.
Place the attached logo ${printDesc}.
${styleNotes ? `Follow these customer style requests: ${styleNotes}.` : ''}
The logo must be clearly visible, properly scaled, and look professionally printed.
Style: professional product photography, clean white studio backdrop, soft lighting, subtle shadow underneath.
Do not add any text.`);
  }
  const usedAI = Boolean(image);
  if (!image) image = await drawCardboardMockup(tinted, productType, specs);
  return { image: await addMockupOverlays(image, specs), usedAI };
}

module.exports = { createMockup, cleanSpecs };
