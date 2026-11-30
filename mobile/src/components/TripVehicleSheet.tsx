import { useEffect, useState } from 'react';

import { fetchRouteGeometry, type RouteGeometry } from '../data/routeGeometry';
import type { TripVehicle } from '../data/tripMap';
import { legHeadsign, lineBadge, type Itinerary, type TransitStep } from '../data/tripPlanning';
import { legLineKey, legSource } from '../hooks/useTripVehicles';
import { VehicleSheet } from './VehicleSheet';

/** A live vehicle tapped on a planned trip's map: the sheet Route View opens, for the ride's line. */
export function TripVehicleSheet({ itinerary, onClose, vehicle }: { itinerary: Itinerary; onClose: () => void; vehicle: TripVehicle | null }) {
  const ride = vehicle ? itinerary.steps.find((step): step is TransitStep => step.kind === 'transit' && step.liveRoute != null && legLineKey(step.liveRoute) === vehicle.lineKey) : undefined;
  const line = ride?.liveRoute;
  const key = line ? legLineKey(line) : null;
  const [loaded, setLoaded] = useState<{ key: string; geometry: RouteGeometry } | null>(null);
  useEffect(() => {
    if (!line || !key || (line.directionId !== 0 && line.directionId !== 1)) return undefined;
    let cancelled = false;
    void fetchRouteGeometry(legSource(line), line.directionId).then((geometry) => {
      if (!cancelled && geometry) setLoaded({ key, geometry });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the line and direction
  }, [key]);
  const geometry = loaded && loaded.key === key ? loaded.geometry : null;
  return (
    <VehicleSheet
      color={vehicle?.color ?? '#000000'}
      destination={ride ? legHeadsign(ride) ?? '' : ''}
      focusStopId={line?.boardStopId}
      focusStopName={ride?.from.name}
      lineName={ride ? lineBadge(ride) : ''}
      liveSource={line ? legSource(line) : undefined}
      mode={vehicle?.mode ?? 'rail'}
      onClaim={() => undefined}
      onClose={onClose}
      onDismiss={() => undefined}
      path={geometry?.path}
      ridingTripId={null}
      sharingEnabled={false}
      stops={geometry?.stops ?? []}
      vehicle={ride ? vehicle : null}
    />
  );
}
