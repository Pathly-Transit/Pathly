import { registerWidgetTaskHandler } from 'react-native-android-widget';

import { androidWidgetTask } from './androidWidgetTask';

// Android wakes this JavaScript, without the app on screen, to draw and refresh the home screen widgets.
registerWidgetTaskHandler(androidWidgetTask);
