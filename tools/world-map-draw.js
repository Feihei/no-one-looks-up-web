// The drawing half of tools/world-map.mjs.
//
// This file is evaluated inside the page, so it can import the project's own
// TypeScript modules straight from the dev server and draw the world it
// generates. It reads its parameters from `window.__MAP_CONFIG` and returns
// a summary of what it drew.
//
// The map is the world's own geometry: blocks are the solid shapes, the
// streets are the negative space between them, exactly like the walk itself.
//
// Two palettes:
// - `web` (default): the dark schematic of the whole map, with a legend.
// - `rust`: the same colours as the Rust build's `examples/world_map.rs`, so a
//   Web close-up and a Rust close-up can be compared side by side.

(async () => {
  const cfg = window.__MAP_CONFIG;
  if (!cfg) throw new Error('__MAP_CONFIG is missing');

  const [pathNet, placement, layout, propsMod, bandMod, ringMod] = await Promise.all([
    import('/src/core/pathNetwork.ts'),
    import('/src/core/placement.ts'),
    import('/src/core/layoutGraph.ts'),
    import('/src/core/props.ts'),
    import('/src/core/band.ts'),
    import('/src/core/ring.ts'),
  ]);

  const { generateWorld, spawnPoint } = pathNet;
  const { planBuildings, planTrees, footprintCorners } = placement;
  const { BlockType, EdgeKind, blockCenter } = layout;
  const { planStreetFurniture } = propsMod;
  const { planBand } = bandMod;
  const { planRingCuts, applyRingCuts } = ringMod;

  const seed = cfg.seed >>> 0;
  const world = cfg.worldSize;

  const { graph, grid } = generateWorld(seed);
  const cuts = planRingCuts(graph, seed);
  applyRingCuts(graph, cuts);
  const buildings = planBuildings(graph, seed);
  const trees = planTrees(graph, seed);
  const furniture = planStreetFurniture(graph, seed);
  const band = planBand(seed, cuts);
  const spawn = spawnPoint(graph, seed);

  // The close-up window: the densest cluster of the requested kind, the same
  // rule the Rust `world_map` example uses for its crops.
  const CROP_KINDS = { village: 'UrbanVillage', oldcity: 'OldCity', apartment: 'Apartment' };
  const cropKind = CROP_KINDS[cfg.cropKind] ?? null;
  const densestCenter = (kind) => {
    const centers = graph.blocks
      .filter((b) => b.kind === kind && !b.isOuter)
      .map((b) => blockCenter(b, 50));
    let best = null;
    for (const a of centers) {
      const count = centers.filter((b) => Math.hypot(b.x - a.x, b.y - a.y) <= 120).length;
      if (!best || count > best.count) best = { count, center: a };
    }
    return best ? best.center : null;
  };

  const cropCenter = cropKind ? densestCenter(cropKind) : null;
  const isCrop = cropCenter !== null;

  const scale = isCrop ? (cfg.cropScale ?? 12) : cfg.scale;
  const winSize = isCrop ? (cfg.cropWidthM ?? 100) : world;
  const winX0 = isCrop ? cropCenter.x - winSize / 2 : 0;
  const winY0 = isCrop ? cropCenter.y - winSize / 2 : 0;
  const mapSize = winSize * scale;
  const ox = isCrop ? 0 : cfg.originX;
  const oy = isCrop ? 0 : cfg.originY;
  const width = isCrop ? Math.round(mapSize) : cfg.width;
  const height = isCrop ? Math.round(mapSize) : cfg.height;
  const legendX = ox + mapSize;

  /** World XZ to canvas pixels. */
  const px = (x) => ox + (x - winX0) * scale;
  const py = (z) => oy + (z - winY0) * scale;

  const WEB = {
    page: '#08090d',
    asphalt: '#22252c',
    frame: '#313643',
    grid50: 'rgba(190,205,230,0.035)',
    grid200: 'rgba(190,205,230,0.075)',
    block: {
      OldCity: '#4b3f2b',
      Apartment: '#3b4051',
      Factory: '#452e30',
      UrbanVillage: '#4d4433',
      Plaza: '#3c443f',
      Forest: '#2a3a26',
    },
    outer: '#191c22',
    building: {
      OldCity: '#c8a061',
      Apartment: '#97a1b8',
      Factory: '#a76b61',
      UrbanVillage: '#d2b88c',
    },
    treeForest: '#3e6a31',
    treeStreet: '#4c7a3d',
    arterial: '#e8ecf3',
    street: '#98a0ad',
    lane: '#767d8a',
    lamp: '#f0c07a',
    spawn: '#f2dfb6',
    text: '#e7e1d3',
    dim: '#9a938a',
    faint: '#6d675f',
  };

  // The Rust `examples/world_map.rs` palette, RGB and all.
  const RUST = {
    page: '#343439',
    asphalt: '#343439',
    frame: '#121214',
    grid50: 'rgba(0,0,0,0)',
    grid200: 'rgba(0,0,0,0)',
    block: {
      OldCity: '#ba4e46',
      Apartment: '#5878b4',
      Factory: '#c4ac4e',
      UrbanVillage: '#ce804a',
      Plaza: '#60b060',
      Forest: '#2e6e4a',
    },
    outer: '#121214',
    building: {
      OldCity: '#54231f',
      Apartment: '#26374f',
      Factory: '#584f22',
      UrbanVillage: '#5c3b22',
    },
    treeForest: '#2e6e4a',
    treeStreet: '#3f804f',
    arterial: '#807c76',
    street: '#565450',
    lane: '#6096af',
    lamp: '#f0c07a',
    spawn: '#f2dfb6',
    text: '#e7e1d3',
    dim: '#9a938a',
    faint: '#6d675f',
  };

  const COLORS = cfg.palette === 'rust' ? RUST : WEB;
  const rustMode = cfg.palette === 'rust';

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.cssText = `position:fixed;left:0;top:0;z-index:2147483647;width:${width}px;height:${height}px;`;
  const ctx = canvas.getContext('2d');

  const font = (size, weight = '') => `${weight} ${size}px ui-monospace, Menlo, Consolas, monospace`;

  /** Multiplies a hex colour's channels (keeps the hue, changes the value). */
  const shadeHex = (hex, factor) => {
    const value = parseInt(hex.slice(1), 16);
    const channel = (c) =>
      Math.max(0, Math.min(255, Math.round(((value >> c) & 0xff) * factor)));
    return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`;
  };

  // ---------------------------------------------------------------- page ---
  ctx.fillStyle = COLORS.page;
  ctx.fillRect(0, 0, width, height);

  // The world rectangle is the street surface first: blocks are drawn on top
  // of it, so the streets read as the gaps between them.
  ctx.fillStyle = COLORS.asphalt;
  ctx.fillRect(ox, oy, mapSize, mapSize);

  // --------------------------------------------------------------- grid ---
  if (!rustMode) {
    const cell = 50;
    ctx.lineWidth = 1;
    for (let x = 0; x <= world; x += cell) {
      ctx.strokeStyle = x % 200 === 0 ? COLORS.grid200 : COLORS.grid50;
      ctx.beginPath();
      ctx.moveTo(Math.round(px(x)) + 0.5, oy);
      ctx.lineTo(Math.round(px(x)) + 0.5, oy + mapSize);
      ctx.stroke();
    }
    for (let z = 0; z <= world; z += cell) {
      ctx.strokeStyle = z % 200 === 0 ? COLORS.grid200 : COLORS.grid50;
      ctx.beginPath();
      ctx.moveTo(ox, Math.round(py(z)) + 0.5);
      ctx.lineTo(ox + mapSize, Math.round(py(z)) + 0.5);
      ctx.stroke();
    }
  }

  // ------------------------------------------------------------- blocks ---
  const path = (points, close = true) => {
    ctx.beginPath();
    points.forEach((p, i) => {
      const X = px(p.x);
      const Y = py(p.y);
      if (i === 0) ctx.moveTo(X, Y);
      else ctx.lineTo(X, Y);
    });
    if (close) ctx.closePath();
  };

  for (const block of graph.blocks) {
    const base = COLORS.block[block.kind] ?? '#3a3f48';
    if (rustMode) {
      // The Rust `world_map` paints the lane ground first, so every gap the
      // plots leave reads as walkable alley, then the plots themselves.
      if (block.children.length > 0) {
        path(block.polygon);
        ctx.fillStyle = '#3e3f44';
        ctx.fill();
        block.children.forEach((child, i) => {
          const factor = [1.0, 0.93, 1.05, 0.97][i % 4];
          path(child.polygon);
          ctx.fillStyle = shadeHex(base, factor);
          ctx.fill();
          ctx.strokeStyle = shadeHex(base, 0.55);
          ctx.lineWidth = Math.max(1, Math.round(0.12 * scale));
          ctx.stroke();
        });
        continue;
      }
    }
    path(block.polygon);
    ctx.fillStyle = block.isOuter ? COLORS.outer : base;
    ctx.fill();
    if (!rustMode) {
      ctx.strokeStyle = 'rgba(220,230,250,0.10)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // --------------------------------------------------------------- band ---
  // The scenery band: the row the walker sees across the ring road. Empty
  // stretches in it are the alleys and the pocket squares.
  if (!rustMode) {
    for (const building of band.buildings) {
      const corners = footprintCorners(
        building.x,
        building.z,
        building.width,
        building.depth,
        building.yaw,
      );
      path(corners);
      ctx.fillStyle = '#332e26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    // Cut ring edges: the street is gone and the band stepped over the
    // corridor, so the outer outline recesses instead of running straight.
    const FRONT = bandMod.BAND_INNER;
    const REACH = bandMod.CUT_REACH;
    ctx.fillStyle = 'rgba(202,104,74,0.55)';
    for (const cut of band.cuts) {
      let x0;
      let x1;
      let z0;
      let z1;
      switch (cut.side) {
        case 0:
          x0 = cut.from;
          x1 = cut.to;
          z0 = FRONT;
          z1 = FRONT + REACH;
          break;
        case 1:
          x0 = cut.from;
          x1 = cut.to;
          z0 = world - FRONT - REACH;
          z1 = world - FRONT;
          break;
        case 2:
          x0 = FRONT;
          x1 = FRONT + REACH;
          z0 = cut.from;
          z1 = cut.to;
          break;
        default:
          x0 = world - FRONT - REACH;
          x1 = world - FRONT;
          z0 = cut.from;
          z1 = cut.to;
          break;
      }
      ctx.fillRect(px(x0), py(z0), (x1 - x0) * scale, (z1 - z0) * scale);
    }
  }

  // ------------------------------------------------------------ streets ---
  // The arterial gets a soft band of its real width so the main road reads
  // as the main road; the other tiers are center lines.
  if (!rustMode) {
    for (const edge of graph.edges) {
      const from = graph.nodes[edge.from];
      const to = graph.nodes[edge.to];
      if (!from || !to) continue;
      if (edge.kind === EdgeKind.Arterial) {
        ctx.strokeStyle = 'rgba(226,232,242,0.16)';
        ctx.lineWidth = Math.max(2, edge.width * scale);
        ctx.beginPath();
        ctx.moveTo(px(from.pos.x), py(from.pos.y));
        ctx.lineTo(px(to.pos.x), py(to.pos.y));
        ctx.stroke();
      }
    }
  }
  for (const edge of graph.edges) {
    const from = graph.nodes[edge.from];
    const to = graph.nodes[edge.to];
    if (!from || !to) continue;
    ctx.strokeStyle =
      edge.kind === EdgeKind.Arterial
        ? COLORS.arterial
        : edge.kind === EdgeKind.Lane
          ? COLORS.lane
          : COLORS.street;
    if (rustMode) {
      ctx.lineWidth =
        edge.kind === EdgeKind.Arterial
          ? Math.max(2, Math.round(0.35 * scale * 1.8))
          : Math.max(1, Math.round(0.35 * scale));
    } else {
      ctx.lineWidth = edge.kind === EdgeKind.Arterial ? 1.8 : 1;
    }
    if (edge.kind === EdgeKind.Lane) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(px(from.pos.x), py(from.pos.y));
    ctx.lineTo(px(to.pos.x), py(to.pos.y));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // ------------------------------------------------------------- trees ---
  if (!rustMode) {
    for (const tree of trees) {
      const r = Math.max(1.1, tree.radius * scale * 0.85);
      ctx.fillStyle = tree.forest ? COLORS.treeForest : COLORS.treeStreet;
      ctx.beginPath();
      ctx.arc(px(tree.x), py(tree.z), r, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const tree of band.trees) {
      const r = Math.max(1.1, tree.radius * scale * 0.85);
      ctx.fillStyle = COLORS.treeStreet;
      ctx.beginPath();
      ctx.arc(px(tree.x), py(tree.z), r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---------------------------------------------------------- buildings ---
  for (const building of buildings) {
    const corners = footprintCorners(
      building.x,
      building.z,
      building.width,
      building.depth,
      building.yaw,
    );
    path(corners);
    ctx.fillStyle = COLORS.building[building.kind] ?? '#b8b0a2';
    ctx.fill();
    if (!rustMode) {
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
  }

  // -------------------------------------------------------------- curbs ---
  if (rustMode) {
    const curbWidth = Math.max(1, Math.round(0.35 * scale));
    ctx.strokeStyle = COLORS.frame;
    ctx.lineWidth = curbWidth;
    for (const block of graph.blocks) {
      if (block.polygon.length < 3) continue;
      path(block.polygon, false);
      ctx.stroke();
    }
    // Junction markers, like the Rust close-ups.
    for (const node of graph.nodes) {
      if (node.kind !== 'Junction') continue;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px(node.pos.x), py(node.pos.y), Math.max(2, 1.1 * scale), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // -------------------------------------------------------------- lamps ---
  if (!rustMode) {
    for (const lamp of furniture.lamps) {
      ctx.fillStyle = COLORS.lamp;
      ctx.beginPath();
      ctx.arc(px(lamp.x), py(lamp.z), 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // -------------------------------------------------------- block labels ---
  const LABELS = {
    OldCity: 'OLD CITY',
    Apartment: 'APARTMENT',
    Factory: 'FACTORY',
    UrbanVillage: 'VILLAGE',
    Plaza: 'PLAZA',
    Forest: 'FOREST',
  };
  if (!rustMode) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const block of graph.blocks) {
      if (block.isOuter) continue;
      const label = LABELS[block.kind];
      if (!label) continue;
      const center = blockCenter(block, 50);
      const xs = block.polygon.map((p) => p.x);
      const zs = block.polygon.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...zs) - Math.min(...zs);
      if (w * h < 900) continue; // too small to carry a label
      ctx.font = font(10);
      ctx.fillStyle = 'rgba(232,236,244,0.62)';
      ctx.fillText(label, px(center.x), py(center.y));
    }
  }

  // -------------------------------------------------------------- spawn ---
  const sx = px(spawn.pos.x);
  const sy = py(spawn.pos.y);
  if (!rustMode) {
    ctx.strokeStyle = COLORS.spawn;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(sx, sy, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(242,223,182,0.9)';
    ctx.beginPath();
    ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
    ctx.fill();
    // The arrow points the way the body faces at the spawn.
    const face = -spawn.yaw;
    const fx = sx + Math.sin(face) * 13;
    const fy = sy - Math.cos(face) * 13;
    ctx.strokeStyle = COLORS.spawn;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.font = font(10);
    ctx.textAlign = 'center';
    ctx.fillStyle = COLORS.spawn;
    ctx.fillText('SPAWN', sx, sy - 16);
  }

  // -------------------------------------------------------------- frame ---
  if (!rustMode) {
    ctx.strokeStyle = COLORS.frame;
    ctx.lineWidth = 2;
    ctx.strokeRect(ox - 1, oy - 1, mapSize + 2, mapSize + 2);
    ctx.fillStyle = COLORS.faint;
    ctx.font = font(10);
    ctx.textAlign = 'left';
    ctx.fillText('-X', ox, oy - 10);
    ctx.textAlign = 'right';
    ctx.fillText('+X', ox + mapSize, oy - 10);
    ctx.textAlign = 'center';
    ctx.fillText('-Z', ox - 22, oy);
    ctx.textAlign = 'left';
    ctx.fillText('+Z', ox - 22, oy + mapSize);
  }

  // ------------------------------------------------------------- legend ---
  if (!rustMode) {
    let ly = oy + 26;
    const lx = legendX + 22;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = COLORS.text;
    ctx.font = font(16, 'bold');
    ctx.fillText('WORLD MAP', lx, ly);
    ly += 18;
    ctx.fillStyle = COLORS.faint;
    ctx.font = font(10);
    ctx.fillText('NO ONE LOOKS UP EVEN ALONE', lx, ly);
    ly += 26;

    const line = (text, color = COLORS.dim) => {
      ctx.fillStyle = color;
      ctx.font = font(11);
      ctx.fillText(text, lx, ly);
      ly += 16;
    };

    line(`SEED  ${seed}`);
    line(`WORLD  ${world} x ${world} m`);
    line(`GRID   ${grid.width} x ${grid.height} cells @ 50 m`);
    line(`NODES  ${graph.nodes.length}   EDGES  ${graph.edges.length}`);
    ly += 8;

    const counts = {};
    for (const kind of Object.keys(COLORS.block)) counts[kind] = 0;
    for (const block of graph.blocks) {
      if (block.isOuter) continue;
      counts[block.kind] = (counts[block.kind] ?? 0) + 1;
    }

    ctx.fillStyle = COLORS.text;
    ctx.font = font(11, 'bold');
    ctx.fillText('BLOCKS', lx, ly);
    ly += 16;
    for (const kind of Object.keys(COLORS.block)) {
      ctx.fillStyle = COLORS.block[kind];
      ctx.fillRect(lx, ly - 9, 13, 11);
      ctx.strokeStyle = 'rgba(220,230,250,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly - 8.5, 13, 11);
      ctx.fillStyle = COLORS.dim;
      ctx.font = font(11);
      ctx.fillText(`${LABELS[kind]}  ${counts[kind]}`, lx + 21, ly);
      ly += 16;
    }
    ly += 10;

    const buildingCounts = {};
    for (const building of buildings) {
      buildingCounts[building.kind] = (buildingCounts[building.kind] ?? 0) + 1;
    }
    ctx.fillStyle = COLORS.text;
    ctx.font = font(11, 'bold');
    ctx.fillText('BUILDINGS', lx, ly);
    ly += 16;
    for (const kind of Object.keys(COLORS.building)) {
      ctx.fillStyle = COLORS.building[kind];
      ctx.fillRect(lx, ly - 9, 13, 11);
      ctx.fillStyle = COLORS.dim;
      ctx.font = font(11);
      ctx.fillText(`${LABELS[kind]}  ${buildingCounts[kind] ?? 0}`, lx + 21, ly);
      ly += 16;
    }
    ly += 10;

    ctx.fillStyle = COLORS.text;
    ctx.font = font(11, 'bold');
    ctx.fillText('STREETS', lx, ly);
    ly += 16;
    const tiers = [
      ['ARTERIAL', COLORS.arterial, 1.8, false],
      ['STREET', COLORS.street, 1, false],
      ['LANE', COLORS.lane, 1, true],
    ];
    for (const [name, color, w, dashed] of tiers) {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(lx, ly - 4);
      ctx.lineTo(lx + 26, ly - 4);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.dim;
      ctx.font = font(11);
      ctx.fillText(name, lx + 34, ly);
      ly += 16;
    }
    ly += 4;

    ctx.fillStyle = COLORS.dim;
    ctx.font = font(11);
    ctx.fillText(`TREES  ${trees.length}`, lx, ly);
    ly += 16;
    ctx.fillText(`POLES  ${furniture.poles.length}`, lx, ly);
    ly += 16;
    ctx.fillText(`LAMPS  ${furniture.lamps.length + furniture.longLamps.length}`, lx, ly);
    ly += 16;
    ctx.fillText(`BAND  ${band.buildings.length} buildings, ${band.squares.length} squares`, lx, ly);
    ly += 16;
    ctx.fillText(`CUTS  ${band.cuts.length} ring edges removed`, lx, ly);
    ly += 26;

    // The scale bar: 100 m of the map, drawn to the same scale as the world.
    const barMeters = 100;
    const barPx = barMeters * scale;
    ctx.strokeStyle = COLORS.text;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(lx, ly - 5);
    ctx.lineTo(lx + barPx, ly - 5);
    ctx.moveTo(lx, ly - 9);
    ctx.lineTo(lx, ly - 1);
    ctx.moveTo(lx + barPx, ly - 9);
    ctx.lineTo(lx + barPx, ly - 1);
    ctx.stroke();
    ctx.fillStyle = COLORS.dim;
    ctx.font = font(11);
    ctx.fillText(`${barMeters} m`, lx, ly + 12);
    ly += 34;

    ctx.fillStyle = COLORS.faint;
    ctx.font = font(10);
    ctx.fillText('generated from src/core/pathNetwork.ts', lx, ly);
  }

  document.body.appendChild(canvas);

  const blockCounts = {};
  for (const block of graph.blocks) {
    const key = block.isOuter ? 'Outer' : block.kind;
    blockCounts[key] = (blockCounts[key] ?? 0) + 1;
  }

  return {
    seed,
    palette: cfg.palette ?? 'web',
    crop: isCrop ? { kind: cropKind, center: cropCenter, widthM: winSize, pxPerM: scale } : null,
    canvas: { width, height },
    blocks: graph.blocks.length,
    blockCounts,
    edges: graph.edges.length,
    nodes: graph.nodes.length,
    buildings: buildings.length,
    trees: trees.length,
    spawn: { x: spawn.pos.x, z: spawn.pos.y, yaw: spawn.yaw },
  };
})()
