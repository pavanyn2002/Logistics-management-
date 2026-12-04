/**
 * The live map (task L17): each trip with a position as a dot coloured by its risk, on the tiles the operator set.
 * Leaflet is loaded only on this page.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { type LiveTrip, type RiskLevel, escapeHtml, onMap, tripLabel } from '../lib/maps';

const BENGALURU: L.LatLngTuple = [12.97, 77.59];
const COLOUR: Record<RiskLevel, string> = { HIGH: '#b3261e', MEDIUM: '#8a5200', OK: '#17734a' };

export default function LiveMapCanvas({ trips, tiles }: { trips: LiveTrip[]; tiles: { url: string; attribution: string } }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: BENGALURU, zoom: 11 });
    // Leaflet writes the attribution as HTML: the operator's text is escaped first.
    L.tileLayer(tiles.url, { attribution: escapeHtml(tiles.attribution), maxZoom: 19 }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    return () => {
      m.remove();
      map.current = null;
      layer.current = null;
      fitted.current = false;
    };
  }, [tiles.url, tiles.attribution]);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const shown = onMap(trips);
    for (const t of shown) {
      const dot = L.circleMarker([t.position.lat, t.position.lng], { radius: 8, color: '#fff', weight: 2, fillColor: COLOUR[t.risk.level], fillOpacity: 0.95 });
      // Leaflet writes a string tooltip as HTML; names come from users, so it gets an element holding plain text.
      const label = document.createElement('span');
      label.textContent = tripLabel(t);
      dot.bindTooltip(label);
      dot.addTo(g);
    }
    // Fit to the vehicles once; later refreshes keep the view the person chose.
    if (!fitted.current && shown.length > 0) {
      m.fitBounds(L.latLngBounds(shown.map((t) => [t.position.lat, t.position.lng] as L.LatLngTuple)).pad(0.2), { maxZoom: 14 });
      fitted.current = true;
    }
  }, [trips]);

  return <div ref={box} className="live-map" data-testid="live-map" role="region" aria-label="Map of trips on the road" />;
}
