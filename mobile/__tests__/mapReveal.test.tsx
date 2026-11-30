import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { useMapReveal } from '../src/map/mapReveal';

function Probe({ onShown, ready, settling }: { onShown: () => void; ready: boolean; settling: boolean }) {
  const { setReady, shown } = useMapReveal(settling, onShown);
  if (ready) setTimeout(setReady, 0);
  return <Text>{shown ? 'shown' : 'covered'}</Text>;
}

describe('showing a map only once it is in place', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stays covered until it has loaded and been framed', () => {
    const onShown = jest.fn();
    const view = render(<Probe onShown={onShown} ready={false} settling={false} />);
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByText('covered')).toBeTruthy();
    view.rerender(<Probe onShown={onShown} ready={true} settling={false} />);
    act(() => jest.advanceTimersByTime(10));
    expect(screen.getByText('covered')).toBeTruthy();
    act(() => jest.advanceTimersByTime(200));
    expect(screen.getByText('shown')).toBeTruthy();
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  it('waits a moment for what frames it, but not for long', () => {
    render(<Probe onShown={jest.fn()} ready={true} settling={true} />);
    act(() => jest.advanceTimersByTime(10));
    act(() => jest.advanceTimersByTime(800));
    expect(screen.getByText('covered')).toBeTruthy();
    act(() => jest.advanceTimersByTime(600));
    expect(screen.getByText('shown')).toBeTruthy();
  });

  it('is shown even if it never loads', () => {
    render(<Probe onShown={jest.fn()} ready={false} settling={true} />);
    act(() => jest.advanceTimersByTime(2600));
    expect(screen.getByText('shown')).toBeTruthy();
  });
});
