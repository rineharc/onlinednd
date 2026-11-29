import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Circle, Group, Image as KImage, Label, Layer, Rect, Shape, Stage, Tag, Text } from "react-konva";
import type Konva from "konva";
import useImage from "use-image";
import type { GameMap, Token, Viewer } from "@onlinednd/shared";
import { canMove } from "./state.ts";
import { cellToPx, fitView, gridPx, initials, placementCell, pxToCell, snapToCell, type Cell } from "./geometry.ts";

interface BoardProps {
  map: GameMap;
  tokens: Token[];
  you: Viewer | null;
  onMove: (tokenId: string, x: number, y: number) => void;
  onHover: (cell: Cell | null) => void;
  /** DM tools: the selected token, highlighted on the board. */
  selectedId?: string | null;
  /** DM tools: called when a token is clicked (or null when empty space is). */
  onSelect?: (tokenId: string | null) => void;
  /** DM tools: when set, clicking a cell places a token of this size there. */
  placing?: { size: number } | null;
  onPlace?: (cell: Cell) => void;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

export function Board({
  map,
  tokens,
  you,
  onMove,
  onHover,
  selectedId = null,
  onSelect,
  placing = null,
  onPlace,
}: BoardProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(containerRef);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const fittedFor = useRef<string | null>(null);
  const [ghost, setGhost] = useState<{ cell: Cell; size: number } | null>(null);
  const [hoverCell, setHoverCell] = useState<Cell | null>(null);

  const world = {
    width: map.offsetX + gridPx(map).width,
    height: map.offsetY + gridPx(map).height,
  };

  // Fit the map to the screen when it first appears or the DM switches maps.
  useEffect(() => {
    if (size.width === 0 || fittedFor.current === map.id) return;
    fittedFor.current = map.id;
    setView(fitView(world, size));
  }, [map.id, size.width, size.height]); // eslint-disable-line react-hooks/exhaustive-deps

  const onWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = e.target.getStage();
    const pointer = stage?.getPointerPosition();
    if (!stage || !pointer) return;
    const old = stage.scaleX();
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, old * (e.evt.deltaY > 0 ? 1 / 1.1 : 1.1)));
    const anchor = { x: (pointer.x - stage.x()) / old, y: (pointer.y - stage.y()) / old };
    setView({ scale, x: pointer.x - anchor.x * scale, y: pointer.y - anchor.y * scale });
  };

  const onMouseMove = (e: Konva.KonvaEventObject<MouseEvent>) => {
    const pos = e.target.getStage()?.getRelativePointerPosition();
    const cell = pos ? pxToCell(map, pos) : null;
    setHoverCell(cell);
    onHover(cell);
  };

  // Clicks that reach the stage hit empty space (tokens stop propagation).
  const onStageClick = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const pos = e.target.getStage()?.getRelativePointerPosition();
    if (placing && onPlace) {
      const cell = pos ? pxToCell(map, pos) : null;
      if (cell) onPlace(placementCell(map, cell, placing.size));
      return;
    }
    onSelect?.(null);
  };

  // While placing, outline where the token would go.
  const placeCell = placing && hoverCell ? placementCell(map, hoverCell, placing.size) : null;

  return (
    <div ref={containerRef} className="board">
      {size.width > 0 && (
        <Stage
          width={size.width}
          height={size.height}
          x={view.x}
          y={view.y}
          scaleX={view.scale}
          scaleY={view.scale}
          draggable
          onDragEnd={(e) => {
            // Token drags bubble up here too; only the stage itself pans.
            if (e.target === e.target.getStage()) {
              setView((v) => ({ ...v, x: e.target.x(), y: e.target.y() }));
            }
          }}
          onWheel={onWheel}
          onMouseMove={onMouseMove}
          onMouseLeave={() => {
            setHoverCell(null);
            onHover(null);
          }}
          onClick={onStageClick}
          onTap={onStageClick}
          style={{ cursor: placing ? "crosshair" : undefined }}
        >
          <Layer>
            <MapBackground map={map} />
            <GridLines map={map} />
            {ghost && (
              <Rect
                {...cellToPx(map, ghost.cell)}
                width={ghost.size * map.cellPx}
                height={ghost.size * map.cellPx}
                stroke="#f5c542"
                strokeWidth={2}
                strokeScaleEnabled={false}
                dash={[6, 4]}
                fill="rgba(245, 197, 66, 0.15)"
                listening={false}
              />
            )}
            {placeCell && placing && (
              <Rect
                {...cellToPx(map, placeCell)}
                width={placing.size * map.cellPx}
                height={placing.size * map.cellPx}
                cornerRadius={(placing.size * map.cellPx) / 2}
                stroke="#6cc28a"
                strokeWidth={2}
                strokeScaleEnabled={false}
                dash={[6, 4]}
                fill="rgba(108, 194, 138, 0.2)"
                listening={false}
              />
            )}
            {tokens.map((t) => (
              <TokenNode
                key={t.id}
                token={t}
                map={map}
                selected={t.id === selectedId}
                onClick={onSelect && !placing ? () => onSelect(t.id) : undefined}
                draggable={canMove(you, t) && !placing}
                mine={you?.kind === "player" && t.ownerPlayerId === you.player.id}
                onDragMove={(cell) => setGhost({ cell, size: t.size })}
                onDragEnd={(cell) => {
                  setGhost(null);
                  if (cell.x !== t.x || cell.y !== t.y) onMove(t.id, cell.x, cell.y);
                }}
              />
            ))}
          </Layer>
        </Stage>
      )}
    </div>
  );
}

function MapBackground({ map }: { map: GameMap }) {
  const [image] = useImage(map.imageUrl ?? "", "anonymous");
  const grid = gridPx(map);
  if (map.imageUrl && image) return <KImage image={image} listening={false} />;
  return (
    <Rect
      x={map.offsetX}
      y={map.offsetY}
      width={grid.width}
      height={grid.height}
      fill="#e9dfc7"
      listening={false}
    />
  );
}

function GridLines({ map }: { map: GameMap }) {
  const { width, height } = gridPx(map);
  return (
    <Shape
      listening={false}
      stroke="rgba(40, 30, 20, 0.35)"
      strokeWidth={1}
      strokeScaleEnabled={false}
      sceneFunc={(ctx, shape) => {
        ctx.beginPath();
        for (let i = 0; i <= map.gridWidth; i++) {
          const x = map.offsetX + i * map.cellPx;
          ctx.moveTo(x, map.offsetY);
          ctx.lineTo(x, map.offsetY + height);
        }
        for (let j = 0; j <= map.gridHeight; j++) {
          const y = map.offsetY + j * map.cellPx;
          ctx.moveTo(map.offsetX, y);
          ctx.lineTo(map.offsetX + width, y);
        }
        ctx.strokeShape(shape);
      }}
    />
  );
}

interface TokenNodeProps {
  token: Token;
  map: GameMap;
  selected: boolean;
  onClick?: () => void;
  draggable: boolean;
  mine: boolean;
  onDragMove: (cell: Cell) => void;
  onDragEnd: (cell: Cell) => void;
}

function TokenNode({ token, map, selected, onClick, draggable, mine, onDragMove, onDragEnd }: TokenNodeProps) {
  const [image] = useImage(token.imageUrl ?? "", "anonymous");
  const pos = cellToPx(map, token);
  const d = token.size * map.cellPx;
  const r = d / 2 - Math.max(2, map.cellPx * 0.05);
  const ring = Math.max(2, map.cellPx * 0.06);
  const label = Math.max(10, map.cellPx * 0.2);

  const setCursor = (e: Konva.KonvaEventObject<MouseEvent>, cursor: string) => {
    const container = e.target.getStage()?.container();
    if (container) container.style.cursor = cursor;
  };

  return (
    <Group
      x={pos.x}
      y={pos.y}
      draggable={draggable}
      opacity={token.hidden ? 0.45 : 1}
      onClick={(e) => {
        if (!onClick) return;
        e.cancelBubble = true;
        onClick();
      }}
      onTap={(e) => {
        if (!onClick) return;
        e.cancelBubble = true;
        onClick();
      }}
      onMouseEnter={(e) => (draggable || onClick) && setCursor(e, draggable ? "grab" : "pointer")}
      onMouseLeave={(e) => setCursor(e, "")}
      onDragStart={(e) => {
        e.target.moveToTop();
        setCursor(e, "grabbing");
      }}
      onDragMove={(e) => onDragMove(snapToCell(map, e.target.position(), token.size))}
      onDragEnd={(e) => {
        const cell = snapToCell(map, e.target.position(), token.size);
        // Snap the node now; React re-renders it from state afterwards.
        e.target.position(cellToPx(map, cell));
        setCursor(e, "grab");
        onDragEnd(cell);
      }}
    >
      {selected && (
        <Circle
          x={d / 2}
          y={d / 2}
          radius={r + ring * 2}
          stroke="#6cc28a"
          strokeWidth={ring * 1.2}
          dash={[ring * 3, ring * 2]}
          listening={false}
        />
      )}
      <Circle
        x={d / 2}
        y={d / 2}
        radius={r}
        fill={token.color}
        stroke={mine ? "#f5c542" : "#ffffff"}
        strokeWidth={ring}
        shadowColor="black"
        shadowBlur={6}
        shadowOpacity={0.5}
        dash={token.hidden ? [6, 4] : undefined}
      />
      {image ? (
        <Group
          clipFunc={(ctx) => {
            ctx.arc(d / 2, d / 2, r - ring / 2, 0, Math.PI * 2);
          }}
        >
          <KImage image={image} x={0} y={0} width={d} height={d} />
        </Group>
      ) : (
        <Text
          text={initials(token.name)}
          width={d}
          height={d}
          align="center"
          verticalAlign="middle"
          fontSize={d * 0.32}
          fontStyle="bold"
          fill="#ffffff"
          listening={false}
        />
      )}
      <NameLabel text={token.name} x={d / 2} y={d - label * 0.6} fontSize={label} />
    </Group>
  );
}

/** Token name on a dark pill, centred under the token. */
function NameLabel({ text, x, y, fontSize }: { text: string; x: number; y: number; fontSize: number }) {
  const ref = useRef<Konva.Label>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node) node.offsetX(node.width() / 2);
  }, [text, fontSize]);
  return (
    <Label ref={ref} x={x} y={y} listening={false}>
      <Tag fill="rgba(20, 16, 24, 0.78)" cornerRadius={fontSize * 0.3} />
      <Text text={text} fontSize={fontSize} padding={fontSize * 0.25} fill="#ffffff" />
    </Label>
  );
}

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize({ width: Math.floor(width), height: Math.floor(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}
