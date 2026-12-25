"""Find the route between the stages of the reference diagram that play each part of a GEPA search."""
from collections import deque

from loupe_core.runs.gepa_facts import ReplayError


def _routes(graph, start, end):
    """Every shortest route from start to end along the diagram's connections, as lists of stage IDs."""
    depth = {start: 0}
    queue = deque([start])
    while queue:
        stage = queue.popleft()
        for after in graph[stage]:
            if after not in depth:
                depth[after] = depth[stage] + 1
                queue.append(after)
    if end not in depth or start == end:
        return []
    routes = []

    def walk(stage, tail):
        if stage == start:
            routes.append([start, *tail])
            return
        for before in graph:
            if stage in graph[before] and depth.get(before) == depth[stage] - 1:
                walk(before, [stage, *tail])
    walk(end, [])
    return sorted(routes)


class Diagram:
    """The reference diagram's connections, and the route between each pair of parts."""

    def __init__(self, diagram, parts, via=()):
        stages = diagram.get("stages") if isinstance(diagram, dict) else None
        if not isinstance(stages, list):
            raise ReplayError("The reference diagram declares no stages")
        self.graph = {s["id"]: [n["to"] for n in s.get("next", [])] for s in stages}
        # A connection declared optional is a route only some runs take, so a route avoids one when it can.
        self.plain = {s["id"]: [n["to"] for n in s.get("next", []) if n.get("optional") is not True] for s in stages}
        self.labels = {s["id"]: s.get("label") or s["id"] for s in stages}
        self.parts, self.via = parts, list(via)
        for name, stage in [*parts.items(), *(("via", v) for v in self.via)]:
            if stage not in self.graph:
                raise ReplayError(f'"{name}" names {stage!r}, which is not a stage on the diagram. '
                                  f'The stages are {", ".join(self.graph)}.')
        if len(set(parts.values())) != len(parts):
            raise ReplayError("Each part of the search must be a different stage")
        self._cache = {}

    def route(self, start, end):
        """The connections from one part to another, as (source, target) pairs."""
        key = (start, end)
        if key not in self._cache:
            a, b = self.parts[start], self.parts[end]
            routes = _routes(self.plain, a, b) or _routes(self.graph, a, b)
            if not routes:
                raise ReplayError(f'The diagram has no route from "{start}" ({a}) to "{end}" ({b})')
            if len(routes) > 1:
                most = max(sum(v in r for v in self.via) for r in routes)
                routes = [r for r in routes if sum(v in r for v in self.via) == most]
            if len(routes) > 1:
                raise ReplayError(f'Two routes lead from "{start}" ({a}) to "{end}" ({b}): '
                                  f'{" → ".join(routes[0])} and {" → ".join(routes[1])}. '
                                  f'Add the stage to pass through to "via".')
            self._cache[key] = list(zip(routes[0], routes[0][1:]))
        return self._cache[key]
