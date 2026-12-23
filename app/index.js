// The app has three ways in: its own screens (Expo Router), a call over the lock screen
// (CallActivity.kt) and the sync that runs without a screen (SyncService.kt).
import { AppRegistry } from 'react-native';
import 'expo-router/entry';

AppRegistry.registerComponent('DeepworkCall', () => require('./src/call/CallRoot').default);
AppRegistry.registerHeadlessTask('DeepworkSync', () => () => require('./src/lib/background').syncInBackground());
