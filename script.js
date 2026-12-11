/**
 * @typedef {Object} ProfileData
 * @property {{name: {full: string}, headline: string, location: {city: string, country: string}, links: Array<{type: string, value: string}>, summary: string}} person
 */

const siteHeader = document.getElementById("site-header");
const heroName = document.querySelector(".hero .name");
const navigationLinks = [...document.querySelectorAll('.site-nav a[href^="#"]')];
const navigationSections = navigationLinks
  .map((link) => document.querySelector(link.getAttribute("href")))
  .filter(Boolean);

navigationLinks.forEach((link) => {
  link.addEventListener("click", (event) => {
    const target = document.querySelector(link.getAttribute("href"));

    if (!target) {
      return;
    }

    event.preventDefault();
    const targetTop = Math.max(0, target.offsetTop - siteHeader.offsetHeight);

    window.scrollTo({
      top: targetTop,
      behavior: "smooth",
    });
  });
});

function updateSiteHeader() {
  siteHeader.classList.toggle("has-scrolled", heroName.getBoundingClientRect().top <= 0);
}

document.addEventListener("scroll", updateSiteHeader, { passive: true });
updateSiteHeader();

function updateActiveNavigation() {
  const marker = window.scrollY + window.innerHeight * 0.35;
  let currentSection;

  navigationSections.forEach((section) => {
    if (section.offsetTop <= marker) {
      currentSection = section;
    }
  });

  // The footer is shorter than the marker offset, so it can only win once the page bottoms out.
  const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  if (atBottom && navigationSections.length) {
    currentSection = navigationSections[navigationSections.length - 1];
  }

  navigationLinks.forEach((link) => {
    const isActive = Boolean(currentSection) &&
      link.getAttribute("href") === `#${currentSection.id}`;
    link.classList.toggle("is-active", isActive);
    if (isActive) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  });
}

document.addEventListener("scroll", updateActiveNavigation, { passive: true });
window.addEventListener("resize", updateActiveNavigation);

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Decorative vessel traffic drawn behind the hero. Positions are generated, not real AIS data. */
function setupHeroChart() {
  const canvas = document.querySelector(".hero-chart");
  const hero = canvas?.parentElement;
  const ctx = canvas?.getContext("2d");

  if (!ctx) {
    return;
  }

  const ACCENT = "#e66f45";
  const TRAIL_LENGTH = 26;
  const TRAIL_INTERVAL = 0.32;
  const CELL = 4;
  const CLEARANCE = 34;
  const SHORE = 24;
  const NAV = 12;
  const FLOW_DIRECTIONS = 16;
  const NEIGHBOURS = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
    [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2],
  ].map(([dx, dy]) => [dx, dy, Math.hypot(dx, dy)]);
  const LOOK_AHEAD = 42;
  const TURN_RATE = 2.4;
  const LOOKOUT = 90;
  const SAFE_PASSING = 26;
  const PERSONAL_SPACE = 14;
  const CPA_HORIZON = 6;
  const GIVE_WAY_TURN = 0.9;
  const BUOY_RADIUS = 8;
  const MAX_BUOYS = 5;
  const BUOY_FADE = 600;
  const LANES = [
    { a: [-0.08, 0.8], b: [1.08, 0.3], spread: 0.05 },
    { a: [-0.08, 0.16], b: [1.08, 0.6], spread: 0.04 },
    { a: [0.18, 1.08], b: [0.6, -0.08], spread: 0.035 },
    { a: [0.72, 1.08], b: [1.06, 0.04], spread: 0.03 },
  ];

  let width = 0;
  let height = 0;
  let vessels = [];
  let pings = [];
  let pointer = null;
  let frame = 0;
  let lastTime = 0;
  let nextPing = 0.6;
  let isOnScreen = true;
  let field = null;
  let nav = null;
  let flows = [];
  let buoys = [];

  const random = (min, max) => min + Math.random() * (max - min);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const angleDelta = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

  // The hero text is rasterised onto a coarse grid and turned into a distance field,
  // so ships can read how far they are from the letters and which way is open water.
  // The thick stroke closes word gaps and counters, so the shoreline wraps whole words.
  function buildField() {
    const cols = Math.max(2, Math.ceil(width / CELL) + 1);
    const rows = Math.max(2, Math.ceil(height / CELL) + 1);
    const mask = document.createElement("canvas");
    mask.width = cols;
    mask.height = rows;
    const maskCtx = mask.getContext("2d", { willReadFrequently: true });
    maskCtx.scale(1 / CELL, 1 / CELL);
    maskCtx.lineWidth = SHORE;
    maskCtx.lineJoin = "round";
    const heroRect = hero.getBoundingClientRect();
    const range = document.createRange();

    hero.querySelectorAll(".name, .title").forEach((element) => {
      const style = getComputedStyle(element);
      maskCtx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const ascent = maskCtx.measureText("Hg").fontBoundingBoxAscent;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let i = 0; i < node.length; i += 1) {
          if (!node.data[i].trim()) {
            continue;
          }
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          const x = rect.left - heroRect.left;
          const y = rect.top - heroRect.top + ascent;
          maskCtx.strokeText(node.data[i], x, y);
          maskCtx.fillText(node.data[i], x, y);
        }
      }
    });

    buoys.forEach((buoy) => {
      if (!buoy.fadeStart) {
        maskCtx.beginPath();
        maskCtx.arc(buoy.x, buoy.y, BUOY_RADIUS, 0, Math.PI * 2);
        maskCtx.fill();
      }
    });

    const alpha = maskCtx.getImageData(0, 0, cols, rows).data;
    const data = new Float32Array(cols * rows);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = alpha[i * 4 + 3] > 60 ? 0 : 1e6;
    }

    const diagonal = Math.SQRT2;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const i = y * cols + x;
        let d = data[i];
        if (x > 0) d = Math.min(d, data[i - 1] + 1);
        if (y > 0) {
          d = Math.min(d, data[i - cols] + 1);
          if (x > 0) d = Math.min(d, data[i - cols - 1] + diagonal);
          if (x < cols - 1) d = Math.min(d, data[i - cols + 1] + diagonal);
        }
        data[i] = d;
      }
    }
    for (let y = rows - 1; y >= 0; y -= 1) {
      for (let x = cols - 1; x >= 0; x -= 1) {
        const i = y * cols + x;
        let d = data[i];
        if (x < cols - 1) d = Math.min(d, data[i + 1] + 1);
        if (y < rows - 1) {
          d = Math.min(d, data[i + cols] + 1);
          if (x < cols - 1) d = Math.min(d, data[i + cols + 1] + diagonal);
          if (x > 0) d = Math.min(d, data[i + cols - 1] + diagonal);
        }
        data[i] = d;
      }
    }
    for (let i = 0; i < data.length; i += 1) {
      data[i] *= CELL;
    }

    field = { cols, rows, data };
    buildNav();
  }

  function distanceAt(x, y) {
    if (!field) {
      return Infinity;
    }
    const gx = clamp(x / CELL, 0, field.cols - 1.001);
    const gy = clamp(y / CELL, 0, field.rows - 1.001);
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const d = field.data;
    const i = y0 * field.cols + x0;
    const top = d[i] * (1 - fx) + d[i + 1] * fx;
    const bottom = d[i + field.cols] * (1 - fx) + d[i + field.cols + 1] * fx;
    return top * (1 - fy) + bottom * fy;
  }

  function awayFromText(x, y) {
    const gx = distanceAt(x + CELL, y) - distanceAt(x - CELL, y);
    const gy = distanceAt(x, y + CELL) - distanceAt(x, y - CELL);
    const length = Math.hypot(gx, gy);
    return length > 1e-6 ? [gx / length, gy / length] : null;
  }

  // Pathfinding grid: cells on the text are blocked and cells near it cost more,
  // so routes keep a berth instead of scraping the letters.
  function buildNav() {
    const cols = Math.ceil(width / NAV) + 1;
    const rows = Math.ceil(height / NAV) + 1;
    const blocked = new Uint8Array(cols * rows);
    const penalty = new Float32Array(cols * rows);
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const d = distanceAt(x * NAV, y * NAV);
        const i = y * cols + x;
        blocked[i] = d < 4 ? 1 : 0;
        penalty[i] = d < CLEARANCE * 1.5 ? (1 - d / (CLEARANCE * 1.5)) * 4 : 0;
      }
    }
    nav = { cols, rows, blocked, penalty };
    flows = [];
  }

  // Cost to leave the screen in one compass direction, routed around the text.
  // Ships descend this field, so every step moves them closer to an exit and none can orbit.
  function flowField(index) {
    if (flows[index]) {
      return flows[index];
    }
    const { cols, rows, blocked, penalty } = nav;
    const angle = (index / FLOW_DIRECTIONS) * Math.PI * 2;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    // Float64 on purpose: Float32 rounding lets the same relaxation succeed forever.
    const cost = new Float64Array(cols * rows).fill(Infinity);
    const heap = [];

    const push = (i, c) => {
      heap.push([c, i]);
      let k = heap.length - 1;
      while (k > 0) {
        const parent = (k - 1) >> 1;
        if (heap[parent][0] <= heap[k][0]) break;
        [heap[parent], heap[k]] = [heap[k], heap[parent]];
        k = parent;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let k = 0;
        for (;;) {
          const left = k * 2 + 1;
          const right = left + 1;
          let smallest = k;
          if (left < heap.length && heap[left][0] < heap[smallest][0]) smallest = left;
          if (right < heap.length && heap[right][0] < heap[smallest][0]) smallest = right;
          if (smallest === k) break;
          [heap[smallest], heap[k]] = [heap[k], heap[smallest]];
          k = smallest;
        }
      }
      return top;
    };

    const reach = Math.abs(dirX) * cols + Math.abs(dirY) * rows;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const onEdge = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
        const i = y * cols + x;
        if (onEdge && !blocked[i]) {
          cost[i] = reach - (x * dirX + y * dirY);
          push(i, cost[i]);
        }
      }
    }

    while (heap.length) {
      const [c, i] = pop();
      if (c > cost[i]) continue;
      const x = i % cols;
      const y = (i - x) / cols;
      for (const [dx, dy, length] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const n = ny * cols + nx;
        if (blocked[n]) continue;
        const next = c + length * (1 + penalty[n]);
        if (next < cost[n]) {
          cost[n] = next;
          push(n, next);
        }
      }
    }

    let highest = 0;
    for (const value of cost) {
      if (value !== Infinity && value > highest) highest = value;
    }
    for (let i = 0; i < cost.length; i += 1) {
      if (cost[i] === Infinity) cost[i] = highest + 40;
    }

    flows[index] = cost;
    return cost;
  }

  function flowHeading(angle, x, y) {
    const turns = ((angle / (Math.PI * 2)) % 1 + 1) % 1;
    const cost = flowField(Math.round(turns * FLOW_DIRECTIONS) % FLOW_DIRECTIONS);
    const sample = (px, py) => {
      const gx = clamp(px / NAV, 0, nav.cols - 1.001);
      const gy = clamp(py / NAV, 0, nav.rows - 1.001);
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const fx = gx - x0;
      const fy = gy - y0;
      const i = y0 * nav.cols + x0;
      const top = cost[i] * (1 - fx) + cost[i + 1] * fx;
      const bottom = cost[i + nav.cols] * (1 - fx) + cost[i + nav.cols + 1] * fx;
      return top * (1 - fy) + bottom * fy;
    };
    const gx = sample(x + NAV, y) - sample(x - NAV, y);
    const gy = sample(x, y + NAV) - sample(x, y - NAV);
    return Math.hypot(gx, gy) > 1e-6 ? Math.atan2(-gy, -gx) : null;
  }

  function laneGeometry(lane) {
    const ax = lane.a[0] * width;
    const ay = lane.a[1] * height;
    const dx = lane.b[0] * width - ax;
    const dy = lane.b[1] * height - ay;
    const length = Math.hypot(dx, dy);
    return { ax, ay, length, ux: dx / length, uy: dy / length };
  }

  function place(vessel, anywhere) {
    vessel.accent = Math.random() < 0.07;
    vessel.speed = random(7, 18);

    if (Math.random() < 0.22) {
      vessel.lane = null;
      vessel.course = random(0, Math.PI * 2);
      vessel.heading = vessel.course;
      if (anywhere) {
        vessel.x = random(0, width);
        vessel.y = random(0, height);
      } else {
        const back = vessel.course + Math.PI;
        const reach = Math.hypot(width, height) / 2 + 30;
        vessel.x = width / 2 + Math.cos(back) * reach + random(-width, width) * 0.3;
        vessel.y = height / 2 + Math.sin(back) * reach + random(-height, height) * 0.3;
      }
      return;
    }

    const choice = LANES[Math.floor(Math.random() * LANES.length)];
    const lane = laneGeometry(choice);
    vessel.lane = lane;
    vessel.direction = Math.random() < 0.5 ? 1 : -1;
    vessel.offset = random(-1, 1) * choice.spread * Math.min(width, height);
    const t = anywhere ? Math.random() : vessel.direction > 0 ? 0 : 1;
    const along = t * lane.length;
    vessel.x = lane.ax + lane.ux * along - lane.uy * vessel.offset;
    vessel.y = lane.ay + lane.uy * along + lane.ux * vessel.offset;
    vessel.heading = Math.atan2(lane.uy * vessel.direction, lane.ux * vessel.direction);
  }

  function spawn(vessel, anywhere) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      place(vessel, anywhere);
      if (distanceAt(vessel.x, vessel.y) > CLEARANCE) {
        break;
      }
    }
    vessel.trail = [];
    vessel.sinceSample = 0;
    vessel.throttle = 1;
  }

  function desiredHeading(vessel) {
    if (!vessel.lane) {
      return vessel.course;
    }
    const { ax, ay, ux, uy } = vessel.lane;
    const lateral = (vessel.x - ax) * -uy + (vessel.y - ay) * ux - vessel.offset;
    const pull = clamp(lateral * 0.012, -0.8, 0.8);
    return Math.atan2(vessel.direction * uy - pull * ux, vessel.direction * ux + pull * uy);
  }

  function trafficGrid() {
    const grid = new Map();
    vessels.forEach((vessel) => {
      const key = (Math.floor(vessel.x / LOOKOUT) + 100) * 100000 + Math.floor(vessel.y / LOOKOUT) + 100;
      const bucket = grid.get(key);
      if (bucket) {
        bucket.push(vessel);
      } else {
        grid.set(key, [vessel]);
      }
    });
    return grid;
  }

  // Closest point of approach against nearby traffic. Only ships ahead of the beam count,
  // so an overtaking ship keeps clear and the one being overtaken holds its course.
  // Threats ahead or to port mean a turn to starboard; a ship abeam to starboard means turn away from it.
  function collisionRisk(vessel, grid) {
    const cx = Math.floor(vessel.x / LOOKOUT) + 100;
    const cy = Math.floor(vessel.y / LOOKOUT) + 100;
    const headingX = Math.cos(vessel.heading);
    const headingY = Math.sin(vessel.heading);
    const ownX = headingX * vessel.speed * vessel.throttle;
    const ownY = headingY * vessel.speed * vessel.throttle;
    let risk = 0;
    let turn = 0;

    for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
      for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
        const bucket = grid.get(gx * 100000 + gy);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other === vessel) continue;
          const px = other.x - vessel.x;
          const py = other.y - vessel.y;
          if (px * px + py * py > LOOKOUT * LOOKOUT || px * headingX + py * headingY < -4) continue;
          const wx = Math.cos(other.heading) * other.speed * other.throttle - ownX;
          const wy = Math.sin(other.heading) * other.speed * other.throttle - ownY;
          const closing = wx * wx + wy * wy;
          const t = closing > 1e-6 ? clamp(-(px * wx + py * wy) / closing, 0, CPA_HORIZON) : 0;
          const miss = Math.hypot(px + wx * t, py + wy * t);
          if (miss < SAFE_PASSING) {
            const threat = (1 - miss / SAFE_PASSING) * (1 - t / CPA_HORIZON);
            const bearing = angleDelta(vessel.heading, Math.atan2(py, px));
            risk = Math.max(risk, threat);
            turn += bearing > Math.PI / 3 ? -threat : threat;
          }
        }
      }
    }
    return { risk, turn: clamp(turn, -1, 1) };
  }

  function keepApart(grid) {
    vessels.forEach((vessel) => {
      const cx = Math.floor(vessel.x / LOOKOUT) + 100;
      const cy = Math.floor(vessel.y / LOOKOUT) + 100;
      for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
        for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
          for (const other of grid.get(gx * 100000 + gy) ?? []) {
            if (other === vessel) continue;
            const dx = vessel.x - other.x;
            const dy = vessel.y - other.y;
            const distance = Math.hypot(dx, dy);
            if (distance > 1e-3 && distance < PERSONAL_SPACE) {
              const nudge = (PERSONAL_SPACE - distance) * 0.25;
              const nextX = vessel.x + (dx / distance) * nudge;
              const nextY = vessel.y + (dy / distance) * nudge;
              if (distanceAt(nextX, nextY) >= Math.min(CLEARANCE, distanceAt(vessel.x, vessel.y))) {
                vessel.x = nextX;
                vessel.y = nextY;
              }
            }
          }
        }
      }
    });
  }

  function steer(vessel, dt, { risk, turn }) {
    let target = desiredHeading(vessel);
    const aheadX = vessel.x + Math.cos(vessel.heading) * LOOK_AHEAD;
    const aheadY = vessel.y + Math.sin(vessel.heading) * LOOK_AHEAD;
    const here = distanceAt(vessel.x, vessel.y);
    const nearest = Math.min(here, distanceAt(aheadX, aheadY));
    const range = CLEARANCE * 2.5;
    const isNear = nearest < range;

    if (isNear) {
      const goal = vessel.lane
        ? Math.atan2(vessel.lane.uy * vessel.direction, vessel.lane.ux * vessel.direction)
        : vessel.course;
      const route = flowHeading(goal, vessel.x, vessel.y);
      if (route !== null) {
        const weight = clamp((range - nearest) / (range - CLEARANCE * 0.5), 0, 1);
        target += angleDelta(target, route) * weight;
      }
      if (vessel.lane) {
        const { ax, ay, ux, uy } = vessel.lane;
        vessel.offset = (vessel.x - ax) * -uy + (vessel.y - ay) * ux;
      }
    }

    if (here < 6) {
      const away = awayFromText(vessel.x, vessel.y);
      if (away) {
        vessel.x += away[0] * (6 - here);
        vessel.y += away[1] * (6 - here);
      }
    }

    // Positive angles turn to starboard on a y-down canvas.
    target += turn * GIVE_WAY_TURN * (isNear ? 0.5 : 1);
    vessel.throttle += (1 - risk * 0.5 - vessel.throttle) * Math.min(1, dt * 2);

    const rate = TURN_RATE * (isNear ? 1.6 : 1) * (1 + risk) * dt;
    vessel.heading += clamp(angleDelta(vessel.heading, target), -rate, rate);
  }

  function step(dt) {
    const grid = trafficGrid();
    const risks = vessels.map((vessel) => collisionRisk(vessel, grid));
    keepApart(grid);
    vessels.forEach((vessel, index) => {
      steer(vessel, dt, risks[index]);
      vessel.x += Math.cos(vessel.heading) * vessel.speed * vessel.throttle * dt;
      vessel.y += Math.sin(vessel.heading) * vessel.speed * vessel.throttle * dt;

      const margin = 60;
      const dx = Math.cos(vessel.heading);
      const dy = Math.sin(vessel.heading);
      const leaving = (vessel.x < -margin && dx < 0) || (vessel.x > width + margin && dx > 0) ||
        (vessel.y < -margin && dy < 0) || (vessel.y > height + margin && dy > 0);
      if (leaving) {
        spawn(vessel, false);
        return;
      }

      vessel.sinceSample += dt;
      if (vessel.sinceSample >= TRAIL_INTERVAL) {
        vessel.sinceSample = 0;
        vessel.trail.push(vessel.x, vessel.y);
        if (vessel.trail.length > TRAIL_LENGTH * 2) {
          vessel.trail.splice(0, 2);
        }
      }
    });

    pings.forEach((ping) => { ping.age += dt; });
    pings = pings.filter((ping) => ping.age < 2.4);
  }

  function nearestVessel() {
    if (!pointer) {
      return null;
    }
    let best = null;
    let bestDistance = 90;
    vessels.forEach((vessel) => {
      const distance = Math.hypot(vessel.x - pointer.x, vessel.y - pointer.y);
      if (distance < bestDistance) {
        best = vessel;
        bestDistance = distance;
      }
    });
    return best;
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    vessels.forEach((vessel) => {
      const trail = vessel.trail;
      if (trail.length < 4) {
        return;
      }
      const gradient = ctx.createLinearGradient(trail[0], trail[1], vessel.x, vessel.y);
      const color = vessel.accent ? "230, 111, 69" : "255, 255, 255";
      gradient.addColorStop(0, `rgba(${color}, 0)`);
      gradient.addColorStop(1, `rgba(${color}, ${vessel.accent ? 0.45 : 0.16})`);
      ctx.strokeStyle = gradient;
      ctx.beginPath();
      ctx.moveTo(trail[0], trail[1]);
      for (let i = 2; i < trail.length; i += 2) {
        ctx.lineTo(trail[i], trail[i + 1]);
      }
      ctx.lineTo(vessel.x, vessel.y);
      ctx.stroke();
    });

    pings.forEach((ping) => {
      const progress = ping.age / 2.4;
      const eased = 1 - Math.pow(1 - progress, 3);
      ctx.strokeStyle = `rgba(230, 111, 69, ${0.55 * (1 - progress)})`;
      ctx.beginPath();
      ctx.arc(ping.x, ping.y, 4 + eased * 34, 0, Math.PI * 2);
      ctx.stroke();
    });

    vessels.forEach((vessel) => {
      ctx.save();
      ctx.translate(vessel.x, vessel.y);
      ctx.rotate(vessel.heading);
      ctx.fillStyle = vessel.accent ? ACCENT : "rgba(255, 255, 255, 0.55)";
      ctx.beginPath();
      ctx.moveTo(5, 0);
      ctx.lineTo(-3.5, 3);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-3.5, -3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    const now = performance.now();
    buoys = buoys.filter((buoy) => !buoy.fadeStart || now - buoy.fadeStart < BUOY_FADE);
    buoys.forEach((buoy) => {
      const grow = Math.min(1, (now - buoy.born) / 400);
      const eased = 1 - Math.pow(1 - grow, 3);
      ctx.globalAlpha = buoy.fadeStart ? Math.max(0, 1 - (now - buoy.fadeStart) / BUOY_FADE) : 1;
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = "rgba(230, 111, 69, 0.35)";
      ctx.beginPath();
      ctx.arc(buoy.x, buoy.y, (BUOY_RADIUS + CLEARANCE * 0.8) * eased, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      ctx.arc(buoy.x, buoy.y, 7 * eased, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(buoy.x, buoy.y, 3.5 * eased, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    const focus = nearestVessel();
    if (focus) {
      const size = 11;
      const arm = 4;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => {
        const cx = focus.x + sx * size;
        const cy = focus.y + sy * size;
        ctx.moveTo(cx - sx * arm, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy - sy * arm);
      });
      ctx.stroke();
    }
  }

  function tick(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000 || 0);
    lastTime = now;
    step(dt);

    nextPing -= dt;
    if (nextPing <= 0 && vessels.length) {
      const accented = vessels.filter((vessel) => vessel.accent);
      const pool = accented.length && Math.random() < 0.7 ? accented : vessels;
      const source = pool[Math.floor(Math.random() * pool.length)];
      pings.push({ x: source.x, y: source.y, age: 0 });
      nextPing = random(0.9, 2.2);
    }

    draw();
    frame = requestAnimationFrame(tick);
  }

  function start() {
    if (frame || prefersReducedMotion || !isOnScreen || document.hidden) {
      return;
    }
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function resize() {
    const rect = hero.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    buildField();

    const count = Math.round(Math.min(150, Math.max(36, (width * height) / 8500)));
    vessels = Array.from({ length: count }, () => {
      const vessel = {};
      spawn(vessel, true);
      return vessel;
    });
    pings = [];
    buoys = buoys.filter((buoy) => buoy.x < width && buoy.y < height);
    const warmUp = TRAIL_LENGTH * TRAIL_INTERVAL;
    for (let elapsed = 0; elapsed < warmUp; elapsed += 0.08) {
      step(0.08);
    }
    draw();
  }

  let fieldQueued = false;
  function refreshField() {
    if (fieldQueued || !width) {
      return;
    }
    fieldQueued = true;
    requestAnimationFrame(() => {
      fieldQueued = false;
      buildField();
      if (prefersReducedMotion) {
        draw();
      }
    });
  }

  const hint = hero.querySelector(".hero-hint");
  if (prefersReducedMotion) {
    hint?.remove();
  } else {
    hero.classList.add("is-interactive");
    if (hint && window.matchMedia("(hover: none)").matches) {
      hint.textContent = "Tap the water to drop a buoy, long-press one to remove it";
    }
  }

  hero.addEventListener("click", (event) => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    if (prefersReducedMotion || event.target.closest(".container")) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (distanceAt(x, y) < CLEARANCE * 0.6) {
      return;
    }
    const active = buoys.filter((buoy) => !buoy.fadeStart);
    if (active.length >= MAX_BUOYS) {
      active[0].fadeStart = performance.now();
    }
    buoys.push({ x, y, born: performance.now(), fadeStart: 0 });
    pings.push({ x, y, age: 0 });
    hint?.classList.add("is-dismissed");
    buildField();
  });

  function buoyAt(event, reach) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let target = null;
    let closest = reach;
    buoys.forEach((buoy) => {
      const distance = Math.hypot(buoy.x - x, buoy.y - y);
      if (!buoy.fadeStart && distance < closest) {
        target = buoy;
        closest = distance;
      }
    });
    return target;
  }

  function removeBuoy(buoy) {
    buoy.fadeStart = performance.now();
    buildField();
  }

  // Only a right-click on a buoy is taken; anywhere else keeps the browser's own menu.
  hero.addEventListener("contextmenu", (event) => {
    const target = prefersReducedMotion ? null : buoyAt(event, 20);
    if (target) {
      event.preventDefault();
      removeBuoy(target);
    }
  });

  let press = null;
  let swallowClick = false;
  const cancelPress = () => {
    clearTimeout(press?.timer);
    press = null;
  };

  hero.addEventListener("pointerdown", (event) => {
    if (prefersReducedMotion || event.pointerType === "mouse") {
      return;
    }
    cancelPress();
    swallowClick = false;
    const target = buoyAt(event, 28);
    if (!target) {
      return;
    }
    press = {
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        removeBuoy(target);
        swallowClick = true;
        press = null;
      }, 500),
    };
  });

  hero.addEventListener("pointermove", (event) => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      cancelPress();
    }
  });
  hero.addEventListener("pointerup", cancelPress);
  hero.addEventListener("pointercancel", cancelPress);

  hero.addEventListener("pointermove", (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (prefersReducedMotion) {
      draw();
    }
  });
  hero.addEventListener("pointerleave", () => {
    pointer = null;
    if (prefersReducedMotion) {
      draw();
    }
  });

  let resizeTimer;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  }).observe(hero);

  new MutationObserver(refreshField).observe(hero.querySelector(".container"), {
    characterData: true,
    childList: true,
    subtree: true,
  });
  document.fonts?.ready.then(refreshField);

  new IntersectionObserver(([entry]) => {
    isOnScreen = entry.isIntersecting;
    if (isOnScreen) {
      start();
    } else {
      stop();
    }
  }).observe(hero);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop();
    } else {
      start();
    }
  });

  resize();
  start();
  requestAnimationFrame(() => canvas.classList.add("is-ready"));
}

setupHeroChart();

function setupTimeline() {
  const timeline = document.querySelector(".timeline");
  const fill = timeline?.querySelector(".timeline-fill");

  if (!fill) {
    return;
  }

  const items = [...timeline.querySelectorAll(".experience-item")];

  const update = () => {
    const marker = window.innerHeight * 0.6;
    const rect = timeline.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, (marker - rect.top) / rect.height));
    fill.style.transform = `scaleY(${progress})`;
    items.forEach((item) => {
      const dotTop = item.getBoundingClientRect().top + 40;
      item.classList.toggle("is-passed", dotTop <= marker);
    });
  };

  document.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
}

function setupSoup() {
  const spacer = document.querySelector(".soup-spacer");
  const soup = document.querySelector(".soup");
  const image = soup?.querySelector("img");
  if (!spacer || !image) {
    return;
  }
  // The animation is 700 KB and most visitors never get this far, so it replaces the still only near the bottom.
  if (!prefersReducedMotion) {
    new IntersectionObserver(([entry], observer) => {
      if (entry.isIntersecting) {
        image.src = "assets/good-soup.webp";
        observer.disconnect();
      }
    }, { rootMargin: "800px 0px" }).observe(spacer);
  }
  // Reveal runs once the spacer fills the screen and finishes just short of the bottom,
  // so a phone's overscroll bounce is not needed to see it all.
  let queued = false;
  const update = () => {
    queued = false;
    const passed = window.innerHeight - spacer.getBoundingClientRect().top;
    const start = window.innerHeight;
    const end = spacer.offsetHeight - window.innerHeight * 0.1;
    const progress = Math.min(1, Math.max(0, (passed - start) / (end - start)));
    soup.style.setProperty("--reveal", (1 - Math.pow(1 - progress, 3)).toFixed(3));
  };
  const onScroll = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(update);
    }
  };

  new IntersectionObserver(([entry]) => {
    soup.classList.toggle("is-visible", entry.isIntersecting);
    if (entry.isIntersecting) {
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onScroll);
      update();
    } else {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    }
  }).observe(spacer);
}


async function loadProfile() {
  /** @type {ProfileData} */
  const response = await fetch("./data.json").then((data) => data.json());
  const titleDiv = document.getElementById("title");
  titleDiv.textContent = response.person.headline;
  const emailLinks = response.person.links.filter((link) => link.type === "email");
  const fallbackEmail = emailLinks[0];
  const workEmail = emailLinks.find((link) => link.subtype === "work");
  const personalEmail = emailLinks.find((link) => link.subtype === "personal") ?? fallbackEmail;
  const externalLinks = response.person.links.filter(
    (link) => link.type !== "email",
  );

  document.getElementById("profile").innerHTML = `
    <div class="profile-heading">
      <h2>Profile</h2>
    </div>
    <div class="profile-grid">
      <div>
        <p class="summary">${response.person.summary}</p>
        <div class="profile-links">
          ${externalLinks.map((link) => `<a class="profile-link" href="${link.value}" target="_blank" rel="noreferrer">${LINK_LABELS[link.type] ?? link.type}</a>`).join("")}
        </div>
      </div>
      <div class="profile-details">
        <div class="detail">
          <span class="detail-label">Based in</span>
          <span class="detail-value">${response.person.location.city}, ${response.person.location.country}</span>
        </div>
        ${personalEmail ? `<div class="detail">
          <span class="detail-label">Contact</span>
          <a class="detail-value" href="mailto:${personalEmail.value}">${personalEmail.value}</a>
        </div>` : ""}
        ${workEmail && workEmail.value !== personalEmail?.value ? `<div class="detail">
          <span class="detail-label">Work Email</span>
          <a class="detail-value" href="mailto:${workEmail.value}">${workEmail.value}</a>
        </div>` : ""}
      </div>
    </div>
  `;

  document.getElementById("experience").innerHTML = `
    <div class="section-heading">
      <h2>Work</h2>
    </div>
    <div class="timeline">
      <div class="timeline-fill" aria-hidden="true"></div>
      ${response.employment.map((role) => `
        <article class="experience-item">
          <div class="experience-meta">
            <strong>${role.organization.name}</strong>
            ${role.organization.location}<br>
            ${formatMonth(role.start_date)} to ${role.current ? "present" : formatMonth(role.end_date)}
          </div>
          <div class="experience-content">
            <h3>${role.title}</h3>
            <ul>${role.highlights.map((highlight) => `<li>${highlight}</li>`).join("")}</ul>
          </div>
        </article>
      `).join("")}
    </div>
  `;

  const skillGroups = response.skills.reduce((groups, skill) => {
    (groups[skill.category] ??= []).push(skill.name);
    return groups;
  }, {});

  document.getElementById("skills-content").innerHTML = `
    <div class="section-heading">
      <h2>Skills &amp; education</h2>
    </div>
    <div class="skill-groups">
      ${Object.entries(skillGroups).map(([category, skills]) => `
        <div class="skill-group">
          <span class="skill-category">${category}</span>
          <ul class="skill-list">${skills.map((skill) => `<li>${skill}</li>`).join("")}</ul>
        </div>
      `).join("")}
    </div>
    <div class="expertise">
      <h3>Core expertise</h3>
      ${response.expertise.map((item) => `<span>${item}</span>`).join("")}
    </div>
    <div class="education">
      <h3>Education</h3>
      ${response.education.map((item) => `
        <div class="education-item">
          <strong>${item.institution}</strong>
          <span>${item.qualification}, ${item.field} · ${item.classification}</span>
        </div>
      `).join("")}
    </div>
  `;

  renderFooter(response.person, personalEmail, externalLinks);
  setupTimeline();
  setupSoup();
}

const LINK_LABELS = { github: "GitHub", linkedin: "LinkedIn" };

function formatMonth(value) {
  const [year, month] = value.split("-").map(Number);
  return new Date(year, month - 1).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}

function renderFooter(person, email, externalLinks) {
  const footer = document.getElementById("footer-content");

  footer.innerHTML = `
    <div class="footer-main">
      <h2>Contact</h2>
      ${email ? `
        <div class="footer-email-row">
          <a class="footer-email" href="mailto:${email.value}">${email.value}</a>
          <button class="footer-copy" type="button" data-email="${email.value}">Copy</button>
          <span class="visually-hidden" aria-live="polite" id="copy-status"></span>
        </div>` : ""}
      <ul class="footer-links">
        ${externalLinks.map((link) => `
          <li><a href="${link.value}" target="_blank" rel="noreferrer">${LINK_LABELS[link.type] ?? link.type}</a></li>
        `).join("")}
      </ul>
    </div>
    <div class="footer-meta">
      <span>&copy; ${new Date().getFullYear()} ${person.name.full}</span>
      <a class="footer-top" href="#about">Back to top</a>
    </div>
  `;

  const copyButton = footer.querySelector(".footer-copy");
  const status = footer.querySelector("#copy-status");
  let resetTimer;

  copyButton?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(copyButton.dataset.email);
      copyButton.textContent = "Copied";
      copyButton.classList.add("is-copied");
      status.textContent = "Email address copied";
    } catch {
      copyButton.textContent = "Copy failed";
      status.textContent = "Could not copy. Select the address instead.";
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copyButton.textContent = "Copy";
      copyButton.classList.remove("is-copied");
      status.textContent = "";
    }, 2000);
  });

  footer.querySelector(".footer-top").addEventListener("click", (event) => {
    event.preventDefault();
    window.scrollTo({ top: 0, behavior: prefersReducedMotion ? "auto" : "smooth" });
  });
}

loadProfile();
