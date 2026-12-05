/**
 * A plan on a map (task L30, PRD RTS-5): each route a coloured line from the hub through its stops and back, the drops
 * numbered in order. Leaflet is loaded only where a plan is shown.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { escapeHtml } from '../lib/maps';
import { ROUTE_COLOURS, type Plan } from '../lib/route-plan';

export default function RoutePlanMapCanvas({ plan, tiles }: { plan: Plan; tiles: { url: string; attribution: string } }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: [plan.hub.lat, plan.hub.lng], zoom: 12 });
    // Leaflet writes the attribution as HTML: the operator's text is escaped first.
    L.tileLayer(tiles.url, { attribution: escapeHtml(tiles.attribution), maxZoom: 19 }).addTo(m);
    const hubPoint: L.LatLngTuple = [plan.hub.lat, plan.hub.lng];
    const all: L.LatLngTuple[] = [hubPoint];
    const label = (text: string) => {
      // Names come from users: a tooltip gets an element holding plain text, never HTML.
      const el = document.createElement('span');
      el.textContent = text;
      return el;
    };
    plan.routes.forEach((r, i) => {
      const colour = ROUTE_COLOURS[i % ROUTE_COLOURS.length];
      const line: L.LatLngTuple[] = [hubPoint, ...r.stops.map((s) => [s.lat, s.lng] as L.LatLngTuple), hubPoint];
      all.push(...line);
      L.polyline(line, { color: colour, weight: 3, opacity: 0.8 }).bindTooltip(label(`Route ${i + 1}`)).addTo(m);
      r.stops.filter((s) => s.kind === 'DROP').forEach((s, n) => {
        L.circleMarker([s.lat, s.lng], { radius: 7, color: '#fff', weight: 2, fillColor: colour, fillOpacity: 0.95 })
          .bindTooltip(label(`Route ${i + 1}, drop ${n + 1}: ${s.orderNo} · ${s.place}`))
          .addTo(m);
      });
    });
    L.circleMarker(hubPoint, { radius: 9, color: '#000', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(label(plan.hub.name)).addTo(m);
    if (all.length > 1) m.fitBounds(L.latLngBounds(all).pad(0.15), { maxZoom: 15 });
    return () => {
      m.remove();
    };
  }, [plan, tiles.url, tiles.attribution]);

  return <div ref={box} className="live-map" data-testid="plan-map" role="region" aria-label="Map of the planned routes" />;
}
