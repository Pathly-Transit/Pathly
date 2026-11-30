import { act, fireEvent, render } from '@testing-library/react-native';
import { Animated, StyleSheet, Text } from 'react-native';

import { AnimatedSwitch } from '../src/components/AnimatedSwitch';
import { SheetModal, SheetPanel, SheetPresence } from '../src/components/SheetPanel';
import { AppSettingsProvider } from '../src/theme/AppSettings';
import { ScreenTransition } from '../src/theme/motion';

// The real timings, which the other tests skip.
jest.mock('../src/theme/sheetMotion', () => ({ SHEET_OPEN_MS: 320, SHEET_CLOSE_MS: 220 }));

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('AnimatedSwitch', () => {
  it('flips on a tap, reports its state, and springs the knob across', () => {
    const spring = jest.spyOn(Animated, 'spring');
    const onValueChange = jest.fn();
    const screen = render(<AppSettingsProvider><AnimatedSwitch accessibilityLabel="Show buses" onValueChange={onValueChange} testID="switch" value={false} /></AppSettingsProvider>);
    const control = screen.getByTestId('switch');
    expect(control.props.accessibilityRole).toBe('switch');
    expect(control.props.accessibilityState).toEqual({ checked: false });
    fireEvent.press(control);
    expect(onValueChange).toHaveBeenCalledWith(true);
    screen.rerender(<AppSettingsProvider><AnimatedSwitch accessibilityLabel="Show buses" onValueChange={onValueChange} testID="switch" value={true} /></AppSettingsProvider>);
    expect(screen.getByTestId('switch').props.accessibilityState).toEqual({ checked: true });
    expect(spring).toHaveBeenCalled();
  });

  it('changes at once under Reduce motion', () => {
    const spring = jest.spyOn(Animated, 'spring');
    const timing = jest.spyOn(Animated, 'timing');
    const screen = render(<AppSettingsProvider initialReducedMotion={true}><AnimatedSwitch onValueChange={jest.fn()} testID="switch" value={false} /></AppSettingsProvider>);
    fireEvent(screen.getByTestId('switch'), 'pressIn');
    expect(spring).not.toHaveBeenCalled();
    expect(timing).not.toHaveBeenCalled();
  });
});

describe('a bottom sheet', () => {
  const sheet = (text: string | null) => (
    <AppSettingsProvider>
      <SheetModal backdropTestID="backdrop" onClose={jest.fn()} visible={text !== null}>
        {text !== null ? <SheetPanel testID="sheet"><Text>{text}</Text></SheetPanel> : null}
      </SheetModal>
    </AppSettingsProvider>
  );
  const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 260 } } };

  it('slides up by its own height once measured, then keeps its content while it drops away', () => {
    jest.useFakeTimers();
    const timing = jest.spyOn(Animated, 'timing');
    const screen = render(sheet('Hello'));
    const hidden = { includeHiddenElements: true };
    const offset = () => StyleSheet.flatten(screen.getByTestId('sheet', hidden).props.style).transform[0].translateY as number;
    expect(timing).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId('sheet', hidden), 'layout', layout);
    act(() => jest.advanceTimersByTime(400));
    expect(offset()).toBe(260);
    expect(timing).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ toValue: 1, duration: 320 }));
    screen.rerender(sheet(null));
    expect(screen.getByText('Hello', hidden)).toBeTruthy();
    act(() => jest.advanceTimersByTime(400));
    expect(screen.queryByText('Hello', hidden)).toBeNull();
    // And it can be opened again.
    screen.rerender(sheet('Again'));
    expect(screen.getByText('Again', hidden)).toBeTruthy();
  });

  it('closes smoothly even when it is mounted only while open', () => {
    jest.useFakeTimers();
    const mounted = (open: boolean) => <AppSettingsProvider><SheetPresence>{open ? <SheetModal backdropTestID="backdrop" onClose={jest.fn()} visible={true}><SheetPanel testID="sheet"><Text>Hello</Text></SheetPanel></SheetModal> : null}</SheetPresence></AppSettingsProvider>;
    const screen = render(mounted(true));
    const hidden = { includeHiddenElements: true };
    fireEvent(screen.getByTestId('sheet', hidden), 'layout', layout);
    act(() => jest.advanceTimersByTime(400));
    screen.rerender(mounted(false));
    expect(screen.getByText('Hello', hidden)).toBeTruthy();
    act(() => jest.advanceTimersByTime(400));
    expect(screen.queryByText('Hello', hidden)).toBeNull();
  });

  it('waits for a sheet still dropping away before another opens over it', () => {
    jest.useFakeTimers();
    const two = (first: boolean) => (
      <AppSettingsProvider>
        <SheetModal backdropTestID="a" onClose={jest.fn()} visible={first}><SheetPanel><Text>First</Text></SheetPanel></SheetModal>
        <SheetModal backdropTestID="b" onClose={jest.fn()} visible={!first}><SheetPanel><Text>Second</Text></SheetPanel></SheetModal>
      </AppSettingsProvider>
    );
    const screen = render(two(true));
    const hidden = { includeHiddenElements: true };
    screen.rerender(two(false));
    expect(screen.queryByText('Second', hidden)).toBeNull();
    act(() => jest.advanceTimersByTime(400));
    expect(screen.queryByText('First', hidden)).toBeNull();
    expect(screen.getByText('Second', hidden)).toBeTruthy();
  });
});

describe('ScreenTransition', () => {
  const slideStart = (screen: ReturnType<typeof render>, text: string) => {
    let node = screen.getByText(text).parent;
    while (node && !StyleSheet.flatten(node.props.style)?.transform) node = node.parent;
    return StyleSheet.flatten(node!.props.style).transform[0].translateX as number;
  };

  it('slides a deeper page in from the right and the page gone back to in from the left', () => {
    const deeper = render(<AppSettingsProvider><ScreenTransition depth={0} group="test"><Text>Hub</Text></ScreenTransition></AppSettingsProvider>);
    deeper.rerender(<AppSettingsProvider><ScreenTransition depth={1} group="test" key="page"><Text>Page</Text></ScreenTransition></AppSettingsProvider>);
    expect(slideStart(deeper, 'Page')).toBeGreaterThan(0);
    deeper.rerender(<AppSettingsProvider><ScreenTransition depth={0} group="test" key="hub"><Text>Hub again</Text></ScreenTransition></AppSettingsProvider>);
    expect(slideStart(deeper, 'Hub again')).toBeLessThan(0);
  });
});
