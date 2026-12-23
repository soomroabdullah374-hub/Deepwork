import { router } from 'expo-router';

/** To where this was opened from; what a reminder opened goes to Today. */
export const goBack = (): void => (router.canGoBack() ? router.back() : router.replace('/today'));
