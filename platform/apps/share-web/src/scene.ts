import type { OfficeFloorLayout, OfficePathNode, ScenePoint } from "@hermes/contracts";
import { useEffect, useRef, useState } from "react";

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

function distance(a: ScenePoint, b: ScenePoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function nearestPathNode(layout: OfficeFloorLayout, point: ScenePoint): OfficePathNode | null {
  return layout.pathNodes.reduce<OfficePathNode | null>((best, node) => {
    if (!best) return node;
    return distance(point, node) < distance(point, best) ? node : best;
  }, null);
}

function pathNodeIds(layout: OfficeFloorLayout, startId: string, endId: string): string[] | null {
  const nodes = new Map(layout.pathNodes.map((node) => [node.id, node]));
  if (!nodes.has(startId) || !nodes.has(endId)) return null;
  if (startId === endId) return [startId];
  const adjacency = new Map<string, string[]>();
  layout.pathNodes.forEach((node) => adjacency.set(node.id, []));
  layout.pathEdges.forEach((edge) => {
    adjacency.get(edge.from)?.push(edge.to);
    adjacency.get(edge.to)?.push(edge.from);
  });
  const distances = new Map<string, number>([[startId, 0]]);
  const previous = new Map<string, string>();
  const pending = new Set(nodes.keys());
  while (pending.size) {
    const current = [...pending].sort(
      (a, b) => (distances.get(a) ?? Infinity) - (distances.get(b) ?? Infinity),
    )[0];
    if (!Number.isFinite(distances.get(current) ?? Infinity)) break;
    pending.delete(current);
    if (current === endId) break;
    const from = nodes.get(current)!;
    for (const next of adjacency.get(current) ?? []) {
      if (!pending.has(next)) continue;
      const to = nodes.get(next)!;
      const candidate = (distances.get(current) ?? 0) + distance(from, to);
      if (candidate < (distances.get(next) ?? Infinity)) {
        distances.set(next, candidate);
        previous.set(next, current);
      }
    }
  }
  const ids = [endId];
  let current = endId;
  while (current !== startId && previous.has(current)) {
    current = previous.get(current)!;
    ids.unshift(current);
  }
  return current === startId ? ids : null;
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
    } else {
      startRef.current();
    }
  }, [targetNodeId, targetPoint.x, targetPoint.y]);

  useEffect(() => {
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
  }, [layout]);

  return { position, transitionMs, moving };
}
