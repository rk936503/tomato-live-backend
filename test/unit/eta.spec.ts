import { distanceMeters, etaSeconds } from '../../src/tracking/eta';

const at = (km: number) => ({ lat: 30 + km / 111.195, lng: 76 });

describe('ETA', () => {
  it('measures distance', () => {
    expect(distanceMeters(at(0), at(1))).toBeCloseTo(1000, 0);
    expect(distanceMeters(at(1), at(1))).toBe(0);
    // Delhi to Mumbai, about 1150 km.
    const delhiMumbai = distanceMeters({ lat: 28.6139, lng: 77.209 }, { lat: 19.076, lng: 72.8777 });
    expect(delhiMumbai / 1000).toBeGreaterThan(1140);
    expect(delhiMumbai / 1000).toBeLessThan(1160);
  });

  it('goes via the restaurant before pickup and directly after it', () => {
    const route = { restaurant: at(0), dropoff: at(2) };
    // 1 km to the restaurant + 2 km to the customer = 3 km × 1.3 at 20 km/h = 702 s
    expect(etaSeconds(at(-1), { ...route, status: 'READY' })).toBe(702);
    // 3 km directly
    expect(etaSeconds(at(-1), { ...route, status: 'PICKED_UP' })).toBe(702);
    expect(etaSeconds(at(1), { ...route, status: 'READY' })).toBe(702);
    expect(etaSeconds(at(1), { ...route, status: 'PICKED_UP' })).toBe(234);
    expect(etaSeconds(at(2), { ...route, status: 'PICKED_UP' })).toBe(0);
  });
});
