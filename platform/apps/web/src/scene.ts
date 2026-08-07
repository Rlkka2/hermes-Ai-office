import type { OfficeFloorLayout, OfficePathNode, RunSummary } from "@hermes/contracts";
import { useEffect, useRef, useState } from "react";

export interface ScenePoint { x: number; y: number }
interface RouteWaypoint extends ScenePoint { nodeId: string | null }
interface MovementTarget { key: string; nodeId: string; point: ScenePoint }
interface MovementController {
  cancelled: boolean;
  frame: number;
  timer: number;
  destination: MovementTarget;
  pending: MovementTarget | null;
  route: RouteWaypoint[];
}

const WAYPOINT_EPSILON = 0.08;
const ARRIVAL_HOLD_MS = 320;

export function nearestPathNode(layout: OfficeFloorLayout, point: ScenePoint): OfficePathNode | null {
  return layout.pathNodes.reduce<OfficePathNode | null>((best, node) => {
    if (!best) return node;
    return distance(point, node) < distance(point, best) ? node : best;
  }, null);
}

export function pathBetween(layout: OfficeFloorLayout, fromId: string, toId: string): ScenePoint[] {
  const ids = pathNodeIds(layout, fromId, toId);
  if (!ids) return [];
  const nodes = new Map(layout.pathNodes.map((node) => [node.id, node]));
  return ids.slice(1).map((id) => nodes.get(id)!).map((node) => ({ x: node.x, y: node.y }));
}

function pathNodeIds(layout: OfficeFloorLayout, fromId: string, toId: string): string[] | null {
  const nodes = new Map(layout.pathNodes.map((node) => [node.id, node]));
  if (!nodes.has(fromId) || !nodes.has(toId)) return null;
  if (fromId === toId) return [fromId];
  const edges = new Map<string, string[]>();
  layout.pathEdges.forEach((edge) => {
    edges.set(edge.from, [...(edges.get(edge.from) ?? []), edge.to]);
    edges.set(edge.to, [...(edges.get(edge.to) ?? []), edge.from]);
  });
  const open = new Set([fromId]);
  const cameFrom = new Map<string, string>();
  const g = new Map([[fromId, 0]]);
  const f = new Map([[fromId, distance(nodes.get(fromId)!, nodes.get(toId)!)] ]);
  while (open.size) {
    const current = [...open].sort((a, b) => (f.get(a) ?? Infinity) - (f.get(b) ?? Infinity))[0];
    if (current === toId) {
      const ids = [current];
      while (cameFrom.has(ids[0])) ids.unshift(cameFrom.get(ids[0])!);
      return ids;
    }
    open.delete(current);
    for (const neighbor of edges.get(current) ?? []) {
      const tentative = (g.get(current) ?? Infinity) + distance(nodes.get(current)!, nodes.get(neighbor)!);
      if (tentative < (g.get(neighbor) ?? Infinity)) {
        cameFrom.set(neighbor, current); g.set(neighbor, tentative);
        f.set(neighbor, tentative + distance(nodes.get(neighbor)!, nodes.get(toId)!)); open.add(neighbor);
      }
    }
  }
  return null;
}

function buildRoute(
  layout: OfficeFloorLayout,
  currentPoint: ScenePoint,
  currentNodeId: string,
  targetNodeId: string,
  targetPoint: ScenePoint,
): RouteWaypoint[] {
  if (distance(currentPoint, targetPoint) <= WAYPOINT_EPSILON) return [];
  const nodes = new Map(layout.pathNodes.map((node) => [node.id, node]));
  const startNode = nodes.get(currentNodeId) ?? nearestPathNode(layout, currentPoint);
  const endNode = nodes.get(targetNodeId) ?? nearestPathNode(layout, targetPoint);
  if (!startNode || !endNode) return [{ ...targetPoint, nodeId: null }];

  const pathIds = pathNodeIds(layout, startNode.id, endNode.id);
  const graphIds = pathIds ?? [startNode.id, endNode.id];
  const candidates: RouteWaypoint[] = [
    { x: startNode.x, y: startNode.y, nodeId: startNode.id },
    ...graphIds.slice(1).map((id) => {
      const node = nodes.get(id)!;
      return { x: node.x, y: node.y, nodeId: node.id };
    }),
    { ...targetPoint, nodeId: endNode.id },
  ];
  return candidates.reduce<RouteWaypoint[]>((route, waypoint) => {
    const previous = route.at(-1);
    if (previous && distance(previous, waypoint) <= WAYPOINT_EPSILON) {
      previous.nodeId = waypoint.nodeId ?? previous.nodeId;
    } else {
      route.push(waypoint);
    }
    return route;
  }, []);
}

function movementTarget(nodeId: string, point: ScenePoint): MovementTarget {
  return { nodeId, point, key: `${nodeId}:${point.x.toFixed(3)}:${point.y.toFixed(3)}` };
}

function movementDuration(from: ScenePoint, to: ScenePoint): number {
  return Math.max(340, Math.min(1800, distance(from, to) * 42));
}

export function usePathMovement(
  layout: OfficeFloorLayout,
  initialPoint: ScenePoint,
  initialNodeId: string,
  targetPoint: ScenePoint,
  targetNodeId: string,
  enabled = true,
) {
  const [position, setPosition] = useState<ScenePoint>(initialPoint);
  const [transitionMs, setTransitionMs] = useState(0);
  const [moving, setMoving] = useState(false);
  const positionRef = useRef(initialPoint);
  const nodeRef = useRef(initialNodeId);
  const targetRef = useRef(movementTarget(targetNodeId, targetPoint));
  const controllerRef = useRef<MovementController | null>(null);
  const startRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const nextTarget = movementTarget(targetNodeId, targetPoint);
    targetRef.current = nextTarget;
    const controller = controllerRef.current;
    if (controller) {
      controller.pending = controller.destination.key === nextTarget.key ? null : nextTarget;
    } else if (enabled) {
      startRef.current();
    }
  }, [enabled, targetNodeId, targetPoint.x, targetPoint.y]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;

    const finishDestination = (controller: MovementController) => {
      setMoving(false);
      const pending = controller.pending;
      if (pending && pending.key !== controller.destination.key) {
        controller.destination = pending;
        controller.pending = null;
        controller.route = buildRoute(
          layout,
          positionRef.current,
          nodeRef.current,
          pending.nodeId,
          pending.point,
        );
        controller.timer = window.setTimeout(() => advance(controller), ARRIVAL_HOLD_MS);
        return;
      }
      controllerRef.current = null;
    };

    const advance = (controller: MovementController) => {
      if (!active || controller.cancelled) return;
      const next = controller.route.shift();
      if (!next) {
        finishDestination(controller);
        return;
      }
      const duration = movementDuration(positionRef.current, next);
      setMoving(true);
      setTransitionMs(duration);
      controller.frame = window.requestAnimationFrame(() => {
        if (!active || controller.cancelled) return;
        positionRef.current = { x: next.x, y: next.y };
        setPosition(positionRef.current);
        controller.timer = window.setTimeout(() => {
          if (next.nodeId) nodeRef.current = next.nodeId;
          advance(controller);
        }, duration + 40);
      });
    };

    const start = () => {
      if (!active || controllerRef.current) return;
      const destination = targetRef.current;
      const controller: MovementController = {
        cancelled: false,
        frame: 0,
        timer: 0,
        destination,
        pending: null,
        route: buildRoute(
          layout,
          positionRef.current,
          nodeRef.current,
          destination.nodeId,
          destination.point,
        ),
      };
      controllerRef.current = controller;
      advance(controller);
    };

    startRef.current = start;
    start();
    return () => {
      active = false;
      startRef.current = () => undefined;
      const controller = controllerRef.current;
      if (controller) {
        controller.cancelled = true;
        window.cancelAnimationFrame(controller.frame);
        window.clearTimeout(controller.timer);
      }
      controllerRef.current = null;
      setMoving(false);
    };
  }, [enabled, layout]);

  return { position, transitionMs, moving };
}

export function actionZone(run: RunSummary): string {
  const event = run.latestEventType ?? "";
  const payload = run.latestPayload ?? {};
  const tool = typeof payload.tool_name === "string" ? payload.tool_name.toLowerCase() : "";
  if (event.includes("approval") || tool.includes("approval") || tool.includes("confirm")) return "approval";
  if (tool.includes("browser") || tool.includes("web") || tool.includes("search") || tool.includes("http")) return "browser";
  if (tool.includes("sql") || tool.includes("postgres") || tool.includes("database") || tool.includes("query")) return "database";
  if (tool.includes("read") || tool.includes("write") || tool.includes("file") || tool.includes("config")) return "archive";
  if (tool.includes("shell") || tool.includes("terminal") || tool.includes("exec") || tool.includes("command")) return "terminal";
  if (event.includes("reason") || event.includes("llm") || event.includes("thought")) return "reasoning";
  if (event.includes("child") || event.includes("agent") || event.includes("collab")) return "collaboration";
  return "tools";
}

export function nodePoint(layout: OfficeFloorLayout, id: string): ScenePoint | null {
  const node = layout.pathNodes.find((item) => item.id === id);
  return node ? { x: node.x, y: node.y } : null;
}

export function distance(a: ScenePoint, b: ScenePoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
