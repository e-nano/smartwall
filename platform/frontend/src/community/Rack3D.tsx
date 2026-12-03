import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Button, Segmented, Select, Space } from "antd";
import { Minus, Plus, RotateCcw } from "lucide-react";
import type { RackAction, RackMovement } from "./model";
import { bayName, binSizes, endClearance, rackAddress, shelfWidth, shelvesPerBay, type RackBinPosition } from "../../../shared/smart-rack.js";

type Point = [number, number, number];
type Point2 = [number, number];
type Colours = [top: string, front: string, side: string];
type Camera = { yaw: number; pitch: number; zoom: number; x: number; y: number };
type Projection = (point: Point) => Point2;
export type RackTile = RackBinPosition & {
  kind: "physical" | "virtual" | "empty";
  action?: RackAction;
  movement?: RackMovement;
  located?: boolean;
  label: string;
  count: number | null;
  online: boolean;
  match: boolean;
};

const scale = 0.4;
const bayWidth = shelfWidth * scale;
const frameDepth = 96;
const shelfSpacing = 48;
const shelfHeight = (shelf: number) => 21 + (shelvesPerBay - shelf) * shelfSpacing;
const frameHeight = shelfHeight(1) + shelfSpacing;
const shelfColours: Colours = ["#9daabe", "#596a83", "#74829b"];
const baseColours: Colours = ["#3b465f", "#182037", "#2a354b"];
const dockColours: Colours = ["#455c7b", "#243653", "#2b4161"];
const postColours: Colours = ["#b4c3d3", "#8da0b7", "#62758e"];
const startCamera: Camera = { yaw: 34, pitch: 20, zoom: 1, x: 0, y: 0 };
const radians = Math.PI / 180;
const viewportWidth = 900;
const viewportHeight = 520;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const mix = (from: string, to: string, amount: number) => "#" + [1, 3, 5].map(offset => {
  const a = parseInt(from.slice(offset, offset + 2), 16);
  const b = parseInt(to.slice(offset, offset + 2), 16);
  return Math.round(a + (b - a) * amount).toString(16).padStart(2, "0");
}).join("");

function projection(camera: Camera, span: number, origin = 0) {
  const sin = Math.sin(camera.yaw * radians);
  const cos = Math.cos(camera.yaw * radians);
  const tilt = Math.sin(camera.pitch * radians);
  const lift = Math.cos(camera.pitch * radians);
  const fit = Math.min(1.28, 810 / (span * Math.abs(cos) + 135 * Math.abs(sin) + 65),
    434 / (frameHeight * lift + tilt * (span * Math.abs(sin) + 135 * Math.abs(cos)) + 16));
  const factor = fit * camera.zoom;
  const project: Projection = ([x, depth, height]) => {
    const dx = x - origin - span / 2;
    const dy = depth - frameDepth / 2;
    return [viewportWidth / 2 + camera.x + factor * (cos * dx + sin * dy),
      viewportHeight / 2 + camera.y + factor * ((sin * dx - cos * dy) * tilt - (height - frameHeight / 2) * lift)];
  };
  return { project, front: cos >= 0, right: sin >= 0, factor, cos, sin, tilt, lift };
}

function frameBin(camera: Camera, tile: RackTile, span: number, origin: number, fitRack: boolean): Camera {
  const view = projection(camera, span, origin);
  const [x, y] = view.project(rackBinCenter(tile));
  const preferredX = viewportWidth / 2 - x;
  const preferredY = viewportHeight / 2 - y;
  if (!fitRack) return { ...camera, x: preferredX, y: preferredY };
  const rack = [origin - 24, origin + span + 24].flatMap(x =>
    [-19, 112].flatMap(depth => [-7, frameHeight + 12].map(height => view.project([x, depth, height]))));
  const keepInView = (index: 0 | 1, viewportSize: number, preferred: number) => {
    const edges = rack.map(point => point[index]);
    const minOffset = 18 - Math.min(...edges);
    const maxOffset = viewportSize - 18 - Math.max(...edges);
    return minOffset <= maxOffset ? clamp(preferred, minOffset, maxOffset) : preferred;
  };
  return { ...camera, x: keepInView(0, viewportWidth, preferredX), y: keepInView(1, viewportHeight, preferredY) };
}

type View = ReturnType<typeof projection>;

function face(project: Projection, points: Point[], fill: string, key?: string) {
  return <polygon key={key} points={points.map(project).join(" ")} fill={fill} stroke="#1d283a" strokeWidth=".7" strokeLinejoin="round" />;
}

function Box({ view, left, right, front, back, bottom, top, colours }: {
  view: View; left: number; right: number; front: number; back: number; bottom: number; top: number; colours: Colours;
}) {
  const { project } = view;
  const z = view.front ? front : back;
  const x = view.right ? right : left;
  return <>
    {face(project, [[x,front,bottom],[x,back,bottom],[x,back,top],[x,front,top]], colours[2])}
    {face(project, [[left,z,bottom],[right,z,bottom],[right,z,top],[left,z,top]], colours[1])}
    {face(project, [[left,front,top],[right,front,top],[right,back,top],[left,back,top]], colours[0])}
  </>;
}

function rackBinCenter(tile: RackTile): Point {
  const { dock } = binSizes[tile.size];
  return [(tile.bay - 1) * bayWidth + (endClearance + tile.offset + dock / 2) * scale, 28, shelfHeight(tile.shelf) + 21];
}

function BinMovement({ tile, view }: { tile: RackTile; view: View }) {
  const movement = tile.movement;
  if (!movement || tile.takenOut) return null;
  const [x,,z] = rackBinCenter(tile);
  const inside = view.project([x, 37, z - 6]);
  const lift = view.project([x, 17, z + 27]);
  const outside = view.project([x, -36, z + 13]);
  const [from, to] = movement.action === "pick" ? [inside, outside] : [outside, inside];
  const size = Math.max(7, view.factor * 11);
  const css = {
    "--piece-x1": `${from[0]}px`, "--piece-y1": `${from[1]}px`,
    "--piece-x2": `${lift[0]}px`, "--piece-y2": `${lift[1]}px`,
    "--piece-x3": `${to[0]}px`, "--piece-y3": `${to[1]}px`
  } as CSSProperties;
  return <g key={movement.id} className="community-rack-movement" data-movement={movement.action} pointerEvents="none" aria-hidden="true" style={css}>
    {Array.from({ length: Math.min(movement.quantity, 3) }, (_, i) => <g key={i} className="community-rack-piece" style={{ animationDelay: `${i * 75}ms` }}>
      <g transform={`translate(${i * size * .66},${i * size * .2}) rotate(24) scale(${size / 10})`}>
        <path d="M-5-2h8l2 2-2 2h-8z" fill={movement.action === "pick" ? "#adceff" : "#a2f4c7"} stroke="#19304e" strokeWidth=".7" />
        <path d="M-4-2v4m2-4v4m2-4v4" stroke="#566d8a" strokeWidth=".65" />
        <rect x="-7" y="-3" width="3" height="6" rx=".7" fill="#dfeaf5" />
      </g>
    </g>)}
  </g>;
}

function RackBin({ tile, view, open }: { tile: RackTile; view: View; open: () => void }) {
  const { project } = view;
  const { body, dock } = binSizes[tile.size];
  const [center] = rackBinCenter(tile);
  const width = body * scale;
  const left = center - width / 2, right = center + width / 2;
  const shelf = shelfHeight(tile.shelf);
  const bottom = shelf + 6, floor = bottom + 3, rim = bottom + 24, fascia = bottom + 29;
  const front = 5, back = 77, wall = 2.6;
  const colour = tile.colour;
  const shade = (amount: number, toward = "#14223b") => mix(colour, toward, amount);
  const edge = shade(.42, "#c6d9f0");
  const empty = tile.kind === "empty" || !!tile.takenOut;
  const offline = tile.kind === "physical" && !tile.online;
  const address = rackAddress(tile);
  const [lx, ly] = project([left, front - .8, fascia]);
  const frontTransform = `matrix(${view.cos * view.factor} ${view.sin * view.tilt * view.factor} 0 ${view.lift * view.factor} ${lx} ${ly})`;
  const leftSide: Point[] = [[left,front,bottom],[left,back,bottom],[left,back,rim],[left,front,fascia]];
  const rightSide: Point[] = [[right,front,bottom],[right,back,bottom],[right,back,rim],[right,front,fascia]];
  const nearFront: Point[] = [[left,front,bottom],[right,front,bottom],[right,front,fascia],[left,front,fascia]];
  const backWall: Point[] = [[left,back,bottom],[right,back,bottom],[right,back,rim],[left,back,rim]];
  const [ex, ey] = project([left, 4, shelf + 7]);

  return <g role="button" tabIndex={0} aria-label={`${tile.label}, ${address}${tile.takenOut ? ", in use" : ""}`}
    aria-current={tile.located || undefined} data-rack-target={address} data-rack-kind={tile.kind}
    data-rack-action={tile.takenOut ? undefined : tile.action}
    className={`community-iso-bin${tile.match ? "" : " community-iso-bin-muted"}`}
    onClick={open} onKeyDown={event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    }}>
    <title>{`${tile.label} · ${address}`}</title>
    <Box view={view} left={center - dock * scale / 2} right={center + dock * scale / 2}
      front={3} back={82} bottom={shelf} top={bottom} colours={dockColours} />
    {empty ? <text x={ex} y={ey} fontSize="8" fontWeight="700" fill="#e1ecfa">{tile.takenOut ? "In use" : "Empty"}</text> :
      <g className={offline ? "community-iso-bin-body is-offline" : "community-iso-bin-body"}>
        {face(project, view.front ? backWall : nearFront, shade(.3))}
        {face(project, view.right ? leftSide : rightSide, shade(.18, "#a8c3dd"))}
        {face(project, [[left+wall,front+wall,floor],[right-wall,front+wall,floor],[right-wall,back-wall,floor],[left+wall,back-wall,floor]], shade(.29))}
        {face(project, [[left+wall,back-wall,floor],[right-wall,back-wall,floor],[right-wall,back-wall,rim],[left+wall,back-wall,rim]], shade(.22))}
        {face(project, view.right ? rightSide : leftSide, colour)}
        {face(project, view.front ? nearFront : backWall, shade(.38))}
        {face(project, [[left,front,fascia],[right,front,fascia],[right-wall,front+wall,fascia],[left+wall,front+wall,fascia]], edge)}
        {face(project, [[right,front,fascia],[right,back,rim],[right-wall,back-wall,rim],[right-wall,front+wall,fascia]], edge)}
        {face(project, [[left,front,fascia],[left,back,rim],[left+wall,back-wall,rim],[left+wall,front+wall,fascia]], edge)}
        {face(project, [[left,back,rim],[right,back,rim],[right-wall,back-wall,rim],[left+wall,back-wall,rim]], edge)}
        {view.front && <g transform={frontTransform} pointerEvents="none">
          <rect x="2" y="3" width={width - 4} height="23" rx="3" fill={shade(.21)} stroke={shade(.56)} strokeWidth=".75" />
          <rect x="6" y="8" width={width - 20} height="15" rx="1.8" fill="#182438" />
          <rect x="7.4" y="9.3" width={width - 22.8} height="12.4" rx=".9" fill={tile.kind === "virtual" ? "#d0e3f2" : "#e0e5e8"} />
          <text x="9" y="15.8" fontSize="6.6" fontWeight="750" fill="#17283d">{offline ? "—" : tile.count ?? "—"}</text>
          <text x="9" y="20.1" fontSize="4.1" fontWeight="650" fill="#344b66">{address}</text>
          <circle cx={width - 8} cy="13" r="3.5" fill="#182438" />
          <circle cx={width - 8} cy="13" r="2.2" className={tile.action ? "community-iso-activity-led" : undefined}
            fill={tile.online ? "#46ab82" : "#768da8"} />
          <path d={`M4 5h1m${width-10} 0h1M4 24h1m${width-10} 0h1`} stroke="#9bb0c8" strokeWidth="1" strokeLinecap="round" />
        </g>}
      </g>}
  </g>;
}

function RackScene({ view, first, bays, tiles, onOpen }: { view: View; first: number; bays: number; tiles: RackTile[]; onOpen: (tile: RackTile) => void }) {
  const left = first * bayWidth;
  const right = (first + bays) * bayWidth;
  const posts = Array.from({ length: bays + 1 }, (_, i) => (first + i) * bayWidth);
  const uprights = (depth: number) => posts.map(x => <Box key={x} view={view} left={x - 2.5} right={x + 2.5} front={depth - 2}
    back={depth + 2} bottom={0} top={frameHeight} colours={postColours} />);
  return <>
    <Box view={view} left={left - 24} right={right + 24} front={-19} back={112} bottom={-7} top={0} colours={baseColours} />
    {uprights(view.front ? frameDepth : 0)}
    {Array.from({ length: shelvesPerBay }, (_, i) => {
      const shelf = shelvesPerBay - i;
      const top = shelfHeight(shelf);
      const row = tiles.filter(tile => tile.shelf === shelf)
        .sort((a, b) => (view.right ? 1 : -1) * ((a.bay - b.bay) * bayWidth + (a.offset - b.offset) * scale));
      return <g key={shelf} data-shelf-height={top}>
        <Box view={view} left={left} right={right} front={0} back={frameDepth} bottom={top - 5} top={top} colours={shelfColours} />
        {row.map(tile => <RackBin key={`${tile.kind}:${tile.binId}`} tile={tile} view={view} open={() => onOpen(tile)} />)}
      </g>;
    })}
    <g data-shelf-height={frameHeight}>
      <Box view={view} left={left} right={right} front={0} back={frameDepth} bottom={frameHeight - 5} top={frameHeight} colours={shelfColours} />
    </g>
    {uprights(view.front ? 0 : frameDepth)}
    {Array.from({ length: bays }, (_, i) => {
      const [x, y] = view.project([(first + i + .5) * bayWidth, frameDepth / 2, frameHeight + 12]);
      return <text key={i} x={x} y={y} fill="#e0eaf5" fontSize="11" fontWeight="700" textAnchor="middle">Bay {bayName(first + i + 1)}</text>;
    })}
    {tiles.filter(tile => tile.movement && !tile.takenOut).map(tile =>
      <BinMovement key={tile.movement!.id} tile={tile} view={view} />)}
  </>;
}

export type CameraFocus = { tile: RackTile; serial: number };

export function Rack3D({ bays, tiles, onOpen, focus }: {
  bays: number; tiles: RackTile[]; onOpen: (tile: RackTile) => void; focus?: CameraFocus;
}) {
  const baysPerSection = 4;
  const [section, setSection] = useState(0);
  const sections = Math.ceil(bays / baysPerSection);
  const clampedSection = Math.min(section, sections - 1);
  const first = section < 0 ? 0 : clampedSection * baysPerSection;
  const count = section < 0 ? bays : Math.min(baysPerSection, bays - first);
  const span = count * bayWidth;
  const origin = first * bayWidth;
  const visible = tiles.filter(tile => tile.bay > first && tile.bay <= first + count);
  const [camera, setCamera] = useState(startCamera);
  const [mode, setMode] = useState<"Rotate" | "Pan">("Rotate");
  const pose = useRef(camera);
  const tween = useRef(0);
  const ignoredFocus = useRef<CameraFocus | undefined>(undefined);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const view = projection(camera, span, origin);

  function update(next: Camera) {
    pose.current = next;
    setCamera(next);
  }

  useEffect(() => {
    if (!focus || ignoredFocus.current === focus) return;
    if (section >= 0 && (focus.tile.bay <= first || focus.tile.bay > first + count)) {
      setSection(Math.floor((focus.tile.bay - 1) / baysPerSection));
      return;
    }
    const start = pose.current;
    const yaw = 15 + 360 * Math.round((start.yaw - 15) / 360);
    const end = frameBin({ ...start, yaw, pitch: 14, x: 0, y: 0 }, focus.tile, span, origin, start.zoom <= 1);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { update(end); return; }
    const started = performance.now();
    const frame = (now: number) => {
      const t = clamp((now - started) / 500, 0, 1);
      const ease = t * t * (3 - 2 * t);
      const blend = (from: number, to: number) => from + (to - from) * ease;
      update({ ...start, yaw: blend(start.yaw, end.yaw), pitch: blend(start.pitch, end.pitch),
        x: blend(start.x, end.x), y: blend(start.y, end.y) });
      if (t < 1) tween.current = requestAnimationFrame(frame);
    };
    tween.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(tween.current);
  }, [focus, span, origin, first, count, section]);

  function apply(change: Partial<Camera>) {
    cancelAnimationFrame(tween.current);
    update({ ...pose.current, ...change });
  }

  function zoom(direction: number) {
    const current = pose.current;
    const nextZoom = clamp(current.zoom * (direction > 0 ? 1.25 : .8), .55, 5);
    const ratio = nextZoom / current.zoom;
    apply({ zoom: nextZoom, x: current.x * ratio, y: current.y * ratio });
  }

  function zoomToBin(tile: RackTile) {
    cancelAnimationFrame(tween.current);
    const current = pose.current;
    const safeYaw = 15 + 360 * Math.round((current.yaw - 15) / 360);
    const camera = { yaw: safeYaw, pitch: 14, zoom: Math.max(current.zoom, 2.5), x: 0, y: 0 };
    update(frameBin(camera, tile, span, origin, false));
  }

  function movePointer(event: PointerEvent<SVGSVGElement>) {
    const track = drag.current;
    if (!track || track.id !== event.pointerId) return;
    const dx = event.clientX - track.x, dy = event.clientY - track.y;
    if (!track.moved && Math.hypot(dx, dy) < 4) return;
    if (!track.moved) event.currentTarget.setPointerCapture(event.pointerId);
    track.moved = true;
    track.x = event.clientX;
    track.y = event.clientY;
    const { x, y, pitch, yaw } = pose.current;
    if (mode === "Pan" || event.shiftKey) {
      const size = event.currentTarget.getBoundingClientRect();
      const ratio = Math.max(viewportWidth / size.width, viewportHeight / size.height);
      apply({ x: clamp(x + dx * ratio, -1600, 1600), y: clamp(y + dy * ratio, -1100, 1100) });
    } else apply({ yaw: yaw + dx * .45, pitch: clamp(pitch - dy * .23, 7, 48) });
  }

  function chooseSection(value: number) {
    ignoredFocus.current = focus;
    cancelAnimationFrame(tween.current);
    update(startCamera);
    setSection(value);
  }

  return <div className="community-rack-iso" role="region" aria-label="3D rack view">
    <div className="community-camera-controls">
      {sections > 1 && <Select size="small" aria-label="Displayed rack bays" value={clampedSection} onChange={chooseSection}
        options={[
          ...Array.from({ length: sections }, (_, i) => ({value: i,
            label: `Bays ${bayName(i * baysPerSection + 1)}–${bayName(Math.min((i + 1) * baysPerSection, bays))}`})),
          { value: -1, label: "All bays" }
        ]} />}
      <Segmented<"Rotate" | "Pan"> aria-label="Camera drag mode" size="small" options={["Rotate", "Pan"]} value={mode} onChange={setMode} />
      <label className="community-camera-orbit">Angle
        <input type="range" min="0" max="359" aria-label="Rotate rack" value={Math.round((camera.yaw % 360 + 360) % 360) % 360}
          onChange={event => apply({ yaw: Number(event.target.value) })} />
      </label>
      <Space size={5}>
        <Button size="small" icon={<Minus size={14} />} aria-label="Zoom out" disabled={camera.zoom <= .55} onClick={() => zoom(-1)} />
        <span className="community-zoom-value">{Math.round(camera.zoom * 100)}%</span>
        <Button size="small" icon={<Plus size={14} />} aria-label="Zoom in" disabled={camera.zoom >= 5} onClick={() => zoom(1)} />
        <Button size="small" icon={<RotateCcw size={14} />} onClick={() => { cancelAnimationFrame(tween.current); update(startCamera); }}>Reset view</Button>
      </Space>
      {focus && visible.some(tile => tile.binId === focus.tile.binId) &&
        <Button size="small" onClick={() => zoomToBin(focus.tile)}>Zoom to bin</Button>}
    </div>
    <svg className="community-rack-canvas" viewBox={`0 0 ${viewportWidth} ${viewportHeight}`} role="group" aria-label="Interactive workshop rack"
      data-camera-yaw={Math.round(camera.yaw)} data-camera-tool={mode}
      onPointerDown={event => {
        if (event.button !== 0) return;
        suppressClick.current = false;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={movePointer}
      onPointerUp={() => { suppressClick.current = !!drag.current?.moved; drag.current = null; }}
      onPointerLeave={() => { if (!drag.current?.moved) drag.current = null; }}
      onPointerCancel={() => { suppressClick.current = true; drag.current = null; }}
      onClickCapture={event => {
        if (suppressClick.current) { suppressClick.current = false; event.stopPropagation(); }
      }}>
      <RackScene view={view} first={first} bays={count} tiles={visible} onOpen={onOpen} />
    </svg>
  </div>;
}
