jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);


// Sheets close at once: tests wait on no animation.
jest.mock('./src/theme/sheetMotion', () => ({ SHEET_OPEN_MS: 0, SHEET_CLOSE_MS: 0 }));

// transit.ts has no React Native/Firebase dependencies of its own, so it's safe to pull in here
// and reuse its real station list/offsets for the Port Jefferson Branch geometry mock below —
// keeping the mock's data consistent with the app's own data instead of a hand-duplicated copy.
const { routeById: mockRouteById, routes: mockRoutes, stopsForDirection: mockStopsForDirection } = require('./src/data/transit');

// Firebase needs real project config (unavailable in Jest) and hits the network on init;
// stub it so existing screens still render as if a user is already signed in.
const mockUser = { uid: 'test-uid', email: 'rider@example.com', emailVerified: true, displayName: 'Pathly Rider', providerData: [{ providerId: 'password' }] };
// Tests sign in as the admin by changing this email (jest.setupAfterEnv.js resets it).
globalThis.__mockAuthUser = mockUser;

jest.mock('firebase/app', () => ({
  getApps: jest.fn(() => []),
  initializeApp: jest.fn(() => ({})),
}));

jest.mock('@firebase/auth', () => ({
  getReactNativePersistence: jest.fn(() => ({})),
  initializeAuth: jest.fn(() => ({})),
}));

jest.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: jest.fn(),
  deleteUser: jest.fn(() => Promise.resolve()),
  EmailAuthProvider: { credential: jest.fn((email, password) => ({ providerId: 'password', email, password })) },
  GoogleAuthProvider: Object.assign(jest.fn(), { credential: jest.fn((idToken) => ({ providerId: 'google.com', idToken })) }),
  OAuthProvider: jest.fn((providerId) => ({ credential: ({ idToken, rawNonce }) => ({ providerId, idToken, rawNonce }) })),
  reauthenticateWithCredential: jest.fn(() => Promise.resolve()),
  revokeAccessToken: jest.fn(() => Promise.resolve()),
  sendPasswordResetEmail: jest.fn(() => Promise.resolve()),
  sendEmailVerification: jest.fn(() => Promise.resolve()),
  signInAnonymously: jest.fn(() => Promise.resolve({})),
  onAuthStateChanged: jest.fn((_auth, callback) => {
    callback(mockUser);
    return () => undefined;
  }),
  signInWithCredential: jest.fn(() => Promise.resolve({ user: { uid: 'apple-uid', displayName: null } })),
  signInWithEmailAndPassword: jest.fn(),
  signOut: jest.fn(),
  // Like Firebase, renames the User object in place.
  updateProfile: jest.fn((user, profile) => {
    Object.assign(user, profile);
    return Promise.resolve();
  }),
}));

// A tiny in-memory Firestore: refs are just paths, writes notify listeners synchronously (like
// Firestore's local-write latency compensation), and collections list newest write first.
// jest.setupAfterEnv.js empties it before each test.
// Native notifications: permission is never granted in tests, so nothing is shown or registered.
jest.mock('expo-notifications', () => ({
  AndroidImportance: { LOW: 2, HIGH: 4 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  dismissNotificationAsync: jest.fn(() => Promise.resolve()),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'ExponentPushToken[test]' })),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  unregisterForNotificationsAsync: jest.fn(() => Promise.resolve()),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false, canAskAgain: false })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false, canAskAgain: false })),
  scheduleNotificationAsync: jest.fn(() => Promise.resolve('notification')),
  setNotificationChannelAsync: jest.fn(() => Promise.resolve(null)),
  setNotificationHandler: jest.fn(),
}));

// Trip guidance speaks and vibrates (useTripGuidanceAlerts); neither has a native module under Jest.
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('firebase/firestore', () => {
  const mockDocs = new Map();
  const mockListeners = new Set();
  const ref = (_db, ...segments) => ({ path: segments.join('/') });
  const snapshotOf = (collectionPath) => ({
    exists: () => mockDocs.has(collectionPath),
    data: () => mockDocs.get(collectionPath),
    docs: [...mockDocs]
      .filter(([path]) => path.startsWith(`${collectionPath}/`) && !path.slice(collectionPath.length + 1).includes('/'))
      .reverse()
      .map(([path, data]) => ({ id: path.split('/').at(-1), data: () => data })),
  });
  const notify = () => mockListeners.forEach((listener) => listener.onNext(snapshotOf(listener.path)));
  return {
    __resetMockFirestore: () => {
      mockDocs.clear();
      mockListeners.clear();
    },
    collection: jest.fn(ref),
    deleteDoc: jest.fn((docRef) => {
      mockDocs.delete(docRef.path);
      notify();
      return Promise.resolve();
    }),
    doc: jest.fn(ref),
    getDoc: jest.fn((docRef) => Promise.resolve({ exists: () => mockDocs.has(docRef.path), data: () => mockDocs.get(docRef.path) })),
    getDocs: jest.fn((queryRef) => Promise.resolve(snapshotOf(queryRef.path))),
    getFirestore: jest.fn(() => ({})),
    limit: jest.fn(),
    onSnapshot: jest.fn((queryRef, onNext) => {
      const listener = { path: queryRef.path, onNext };
      mockListeners.add(listener);
      onNext(snapshotOf(listener.path));
      return () => mockListeners.delete(listener);
    }),
    orderBy: jest.fn(),
    query: jest.fn((collectionRef) => collectionRef),
    runTransaction: jest.fn(async (_db, update) => {
      await update({
        get: async (docRef) => ({ exists: () => mockDocs.has(docRef.path), data: () => mockDocs.get(docRef.path) }),
        set: (docRef, data) => {
          mockDocs.set(docRef.path, data);
          notify();
        },
      });
    }),
    arrayUnion: jest.fn((...values) => values),
    serverTimestamp: jest.fn(() => null),
    setDoc: jest.fn((docRef, data, options) => {
      const merged = options?.merge ? { ...mockDocs.get(docRef.path), ...data } : data;
      mockDocs.delete(docRef.path);
      mockDocs.set(docRef.path, merged);
      notify();
      return Promise.resolve();
    }),
  };
});

// Resolves with one upcoming live prediction per direction and a tiny two-stop geometry by
// default, echoing back whatever routeId was actually requested (not a single hardcoded one —
// every live route needs to see its own routeId match, or applyRouteLive treats it as a
// mismatch and reports an error status, same as it would for real mismatched data).
jest.mock('firebase/functions', () => {
  // Every callable's mock, by name, so the batch mock can answer through the per-route one.
  const mockCallables = new Map();
  const create = (name) => {
    // No walk to draw unless a test says otherwise.
    if (name === 'getWalkingPath') return jest.fn(() => Promise.resolve({ data: { walk: null } }));
    if (name === 'findNearbyTransit') {
      // Mirrors every demo-catalog live route as a "discovered" result, so tests can open a
      // route through the real dynamic-discovery path, not just a pinned one. Which of these
      // actually show up in the Nearby list is production code's job (HomeScreen.tsx's
      // filterOutPinnedDuplicates), not this mock's — a pinned route's real line (e.g.
      // ronkonkoma/LIRR route 10) is correctly excluded only while it's actually pinned.
      return jest.fn(() => Promise.resolve({
        data: {
          routes: mockRoutes
            .filter((route) => route.liveSource)
            .map((route) => ({
              agencyId: route.liveSource.agencyId,
              agencyDisplayName: route.agency,
              routeId: route.liveSource.routeId,
              routeName: route.routeName,
              shortName: route.shortName,
              color: route.color,
              distanceMeters: 500,
              direction1: { stopId: route.liveSource.direction1StopId, name: route.directions[0].stopName, headsign: route.directions[0].direction },
              direction0: { stopId: route.liveSource.direction0StopId, name: route.directions[1].stopName, headsign: route.directions[1].direction },
            })),
        },
      }));
    }
    if (name === 'getNearestRouteStop') {
      // Echoes back stops distinct from any route's hardcoded fallback (see transit.ts) so
      // tests can tell the dynamic nearest-stop lookup actually overrode it. Each direction
      // gets its own stop/name, matching the real backend never assuming they share a station.
      return jest.fn((request) => Promise.resolve({
        data: {
          distanceMeters: 321,
          direction1: { stopId: 'mock-nearest-1', name: `Mock Nearest Stop 1 for ${request?.routeId ?? ''}`, headsign: 'Mock Headsign 1' },
          direction0: { stopId: 'mock-nearest-0', name: `Mock Nearest Stop 0 for ${request?.routeId ?? ''}`, headsign: 'Mock Headsign 0' },
        },
      }));
    }
    // Line search finds the Port Jefferson Branch by "port"; anything else matches nothing.
    if (name === 'searchTransitRoutes' || name === 'describeTransitRoute') {
      const pj = mockRouteById.ronkonkoma;
      const line = {
        agencyId: pj.liveSource.agencyId,
        agencyDisplayName: pj.agency,
        routeId: pj.liveSource.routeId,
        routeName: pj.routeName,
        shortName: pj.shortName,
        color: pj.color,
        distanceMeters: 500,
        direction1: { stopId: pj.liveSource.direction1StopId, name: pj.directions[0].stopName, headsign: pj.directions[0].direction },
        direction0: { stopId: pj.liveSource.direction0StopId, name: pj.directions[1].stopName, headsign: pj.directions[1].direction },
      };
      if (name === 'describeTransitRoute') return jest.fn(() => Promise.resolve({ data: { route: line } }));
      return jest.fn((request) => Promise.resolve({ data: { routes: /port/i.test(request?.query ?? '') ? [line] : [] } }));
    }
    // No transfer badges from the backend unless a test says otherwise (the PJ Branch's generated ones still show).
    if (name === 'getRouteTransfers') return jest.fn(() => Promise.resolve({ data: { transfers: {} } }));
    // "Choose on map" names its pin by the address there.
    if (name === 'reverseGeocode') return jest.fn(() => Promise.resolve({ data: { address: { placeId: 'pin-place', title: '100 Nicolls Rd', subtitle: 'Stony Brook, NY 11794' } } }));
    if (name === 'getRouteGeometry') {
      return jest.fn((request) => {
        if (request?.routeId === '10') {
          // The Port Jefferson Branch's real station list/offsets (transit.ts), reused rather
          // than hand-duplicated, so tests asserting specific real stop names/times (e.g.
          // "Port Jefferson, departs 10:04 AM") exercise the same data the real backend would
          // return. ronkonkoma's liveSource has direction1Index: 0, so GTFS direction_id 1
          // corresponds to `directions` index 0.
          const directionIndex = request.directionId === 1 ? 0 : 1;
          const stops = mockStopsForDirection(mockRouteById.ronkonkoma, directionIndex);
          // Each station sits at the same spot in both directions (positioned by its westbound
          // order), so the eastbound list and path run the opposite way across the map.
          const lastStop = stops.length - 1;
          const place = (i) => (request.directionId === 1 ? i : lastStop - i);
          return Promise.resolve({
            data: {
              headsign: 'Mock Destination',
              stops: stops.map((stop, i) => ({ stopId: String(i), name: stop.name, lat: 40.9 - place(i) * 0.01, lon: -73.1 + place(i) * 0.01, offsetMinutes: stop.offsetMinutes })),
              // A real-shape-like path: three points per stop-to-stop hop, so tests can tell it
              // apart from a line that simply joins the stops.
              path: Array.from({ length: lastStop * 3 + 1 }, (_, i) => {
                const at = request.directionId === 1 ? i : lastStop * 3 - i;
                return { lat: 40.9 - (at / 3) * 0.01, lon: -73.1 + (at / 3) * 0.01 + (at % 3 ? 0.002 : 0) };
              }),
            },
          });
        }
        // Other live routes (E, 7) just need a plausible stop count for map-rendering tests —
        // stop counts mirror the real station counts those tests assert on (E train: 32, 7
        // train: 21), with real-feeling, monotonically increasing offsets.
        const stopCountByRouteId = { E: 32, '7': 21 };
        const stopCount = stopCountByRouteId[request?.routeId] ?? 2;
        return Promise.resolve({
          data: {
            headsign: 'Mock Destination',
            stops: Array.from({ length: stopCount }, (_, i) => ({
              stopId: `mock-${i}`,
              name: `Mock Stop ${i}`,
              lat: 40.9 - i * 0.01,
              lon: -73.1 + i * 0.01,
              offsetMinutes: i * 2,
            })),
          },
        });
      });
    }
    if (name === 'getRoutesLiveStatus') {
      // Answers each route through the getRouteLiveStatus mock, so tests that customize that one
      // (and count its calls by routeId) cover batched requests too.
      return jest.fn((request) => Promise.all((request?.routes ?? []).map((route) => mockCallables.get('getRouteLiveStatus')({
        ...route,
        ...(request.lat !== undefined ? { lat: request.lat, lon: request.lon } : {}),
      }).then(({ data }) => ({ ok: true, data }), () => ({ ok: false, code: 'internal' })))).then((results) => ({ data: { results } })));
    }
    if (name === 'planTrip') {
      // Two real itineraries (Stony Brook University to Penn Station), normalized from a recorded
      // Routes API response: LIRR with a Hicksville change, and Suffolk bus 51 to the LIRR.
      return jest.fn(() => Promise.resolve({ data: { itineraries: JSON.parse(JSON.stringify(require('./__tests__/fixtures/itineraries-sbu-penn.json'))) } }));
    }
    if (name === 'getStopDepartures') {
      // A short full-day list: one live departure, then the timetable.
      return jest.fn(() => Promise.resolve({
        data: {
          departures: [
            { minutes: 4, live: true, peakOffpeak: null },
            { minutes: 34, live: false, peakOffpeak: null },
            { minutes: 95, live: false, peakOffpeak: null },
          ],
        },
      }));
    }
    if (name === 'searchTransitStops') {
      // Pathly's own stops: Jamaica's LIRR station for "jamaica", nothing otherwise. Station lookups
      // (Google's station rows) find Sutphin Blvd's subway station.
      const sutphin = { id: 'subway:G06', name: 'Sutphin Blvd-Archer Av-JFK Airport', agencyLabel: 'MTA Subway', mode: 'subway', location: { lat: 40.7003, lng: -73.8079 }, routes: [{ shortName: 'E', color: '#0062CF' }, { shortName: 'J', color: '#8E5C33' }, { shortName: 'Z', color: '#8E5C33' }] };
      return jest.fn(({ query, stations }) => Promise.resolve({
        data: stations ? { stations: stations.map((station) => (station.name.toLowerCase().startsWith('sutphin') ? sutphin : null)) } : {
          stops: String(query).toLowerCase().includes('jamaica')
            ? [{
              id: 'lirr:15',
              name: 'Jamaica',
              agencyLabel: 'LIRR',
              mode: 'rail',
              location: { lat: 40.6995, lng: -73.8087 },
              routes: ['Babylon Branch', 'Far Rockaway Branch', 'Hempstead Branch', 'Long Beach Branch', 'Montauk Branch', 'Oyster Bay Branch', 'Port Jefferson Branch', 'Ronkonkoma Branch']
                .map((shortName) => ({ shortName, color: '#00985F' })),
            }]
            : [],
        },
      }));
    }
    if (name === 'getBackendStatus') {
      return jest.fn(() => Promise.resolve({
        data: {
          checkedAt: '2026-10-14T12:00:00.000Z',
          agencies: [
            { agencyId: 'lirr', displayName: 'LIRR', snapshot: { state: 'published', version: 'abcdef123456', publishedAt: '2026-10-14T06:00:00.000Z', serviceEndDate: '20261231' }, ageHours: 6, lastRefresh: { at: '2026-10-14T06:00:00.000Z', ok: true, result: 'unchanged' }, live: { configured: true, ok: true, ms: 120, status: 200 } },
            { agencyId: 'nice', displayName: 'NICE Bus', snapshot: { state: 'missing' }, lastRefresh: null, live: { configured: false } },
          ],
          myRateLimits: { planTrip: { remaining: 19, perMinute: 20 } },
        },
      }));
    }
    return jest.fn((request) => Promise.resolve({
      data: {
        routeId: request?.routeId ?? '',
        routeName: 'Mock Route',
        vehicles: [],
        stopPredictions: {
          towardDirection1: [{ minutes: 4, live: true, peakOffpeak: null }],
          towardDirection0: [{ minutes: 18, live: false, peakOffpeak: null }],
        },
      },
    }));
  };
  return {
    getFunctions: jest.fn(() => ({})),
    httpsCallable: jest.fn((_functions, name) => {
      if (!mockCallables.has(name)) mockCallables.set(name, create(name));
      return mockCallables.get(name);
    }),
  };
});

// Keep location deterministic in tests: permission denied, so screens render with the
// Stony Brook fallback rather than racing a real (mocked) GPS lookup.
jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'denied' })),
  getForegroundPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'denied', canAskAgain: false })),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(() => Promise.resolve(null)),
  watchPositionAsync: jest.fn(() => Promise.resolve({ remove: jest.fn() })),
  Accuracy: { Balanced: 3, High: 4, BestForNavigation: 6 },
}));

// The map kit (src/map) draws with MapLibre, which needs a real native module (or WebGL) that
// doesn't exist under Jest. Each piece renders as a plain view carrying its props, so tests read a
// line's color or a stop dot's look from the view, and fire the map's events on it directly.
jest.mock('./src/map/MapCanvas', () => {
  const { forwardRef, useEffect, useImperativeHandle } = require('react');
  const { View } = require('react-native');
  // Shared across every map so tests can assert when a map was told to move, set the camera a
  // map reports, and say where a point is on the screen.
  const mockEaseTo = jest.fn();
  const mockFitPoints = jest.fn();
  const mockPointForCoordinate = jest.fn(() => Promise.resolve({ x: 0, y: 0 }));
  const mockCamera = { bearing: 0, pitch: 0 };
  const MockMapCanvas = forwardRef(({ children, onReady, ...props }, ref) => {
    // The base map the real canvas would draw for the theme, for tests to read.
    const { useTheme } = require('./src/theme/AppSettings');
    const { pathlyMapStyle } = require('./src/map/mapStyle');
    const mapStyle = pathlyMapStyle(useTheme().isDark);
    useImperativeHandle(ref, () => ({
      easeTo: mockEaseTo,
      fitPoints: mockFitPoints,
      getCamera: () => Promise.resolve({ center: props.initialCamera.center, zoom: props.initialCamera.zoom, ...mockCamera }),
      pointForCoordinate: mockPointForCoordinate,
    }));
    // Loaded at once, as a real map is soon after it mounts.
    useEffect(() => {
      onReady?.();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <View {...props} mapStyle={mapStyle}>{children}</View>;
  });
  const MockMapPolyline = (props) => <View {...props} />;
  // Each circle as a view styled as it's drawn, named by its testID.
  const MockMapCircles = ({ circles, onPress, testID }) => (
    <View testID={testID}>
      {circles.map((circle) => (
        <View
          circle={circle}
          key={circle.key}
          onPress={onPress ? () => onPress(circle.key) : undefined}
          style={{ width: circle.radius * 2, height: circle.radius * 2, borderRadius: circle.radius, backgroundColor: circle.color, borderColor: circle.strokeColor, borderWidth: circle.strokeWidth ?? 0, opacity: circle.opacity ?? 1 }}
          testID={circle.testID ?? `${testID}-${circle.key}`}
        />
      ))}
    </View>
  );
  const MockMapMarker = ({ children, ...props }) => <View {...props}>{children}</View>;
  // The rider's dot, with its look (faded when stale) on a child view and its beam when there's a heading.
  const MockMapLocationDot = ({ heading, stale, testID, ...props }) => (
    <View {...props} heading={heading} testID={testID}>
      {heading != null ? <View testID="heading-beam" /> : null}
      <View accessibilityLabel="Current location" style={{ opacity: stale ? 0.45 : 1 }} testID={`${testID}-visual`} />
    </View>
  );
  return {
    __esModule: true,
    MapCanvas: MockMapCanvas,
    MapPolyline: MockMapPolyline,
    MapCircles: MockMapCircles,
    MapMarker: MockMapMarker,
    MapLocationDot: MockMapLocationDot,
    mockCamera,
    mockEaseTo,
    mockFitPoints,
    mockPointForCoordinate,
  };
});

jest.mock('@expo/vector-icons/Ionicons', () => {
  const { Text } = require('react-native');
  const MockIcon = ({ name, ...props }) => <Text {...props}>{name}</Text>;
  MockIcon.font = {};
  return { __esModule: true, default: MockIcon };
});

// Icons draw as SVG; in tests each renders its Phosphor glyph name as text so screens can be queried by icon.
jest.mock('./src/components/PhosphorGlyph', () => {
  const { Text } = require('react-native');
  const MockGlyph = ({ name, color, size, ...props }) => <Text {...props} accessibilityElementsHidden={true} importantForAccessibility="no-hide-descendants">{name}</Text>;
  return { __esModule: true, PhosphorGlyph: MockGlyph };
});

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => {
  const { Text } = require('react-native');
  const MockIcon = ({ name, ...props }) => <Text {...props}>{name}</Text>;
  MockIcon.font = {};
  return { __esModule: true, default: MockIcon };
});
