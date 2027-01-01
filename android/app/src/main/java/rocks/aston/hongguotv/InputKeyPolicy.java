package rocks.aston.hongguotv;

import android.view.KeyEvent;

/** The login page uses an app-owned numeric keypad, so page navigation owns TV arrows. */
final class InputKeyPolicy {
    private InputKeyPolicy() {}

    static boolean isBackKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE;
    }

    static boolean routePlaybackMenuKey(boolean playbackPageActive, int keyCode) {
        return playbackPageActive && (keyCode == KeyEvent.KEYCODE_MENU
                || keyCode == KeyEvent.KEYCODE_TV_CONTENTS_MENU
                || keyCode == KeyEvent.KEYCODE_TV_MEDIA_CONTEXT_MENU);
    }

    static boolean routeFullscreenPlaybackConfirm(boolean fullscreenPlayback, boolean editing, boolean keyboardVisible, int keyCode) {
        return fullscreenPlayback && !editing && !keyboardVisible &&
                (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER ||
                        keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER);
    }

    static boolean shouldDismissInputBack(InputEditingState.Snapshot state) {
        return state != null && state.shouldDismissBack();
    }

    static boolean routeVerticalKey(boolean editing, boolean keyboardVisible) {
        // The old login implementation used a native IME. The current login
        // screen uses an HTML keypad, so a stale Android 6 visible-frame
        // report must not hand DPAD navigation back to WebView's native focus
        // search. Keep the editing guard for any future native text field.
        return !editing;
    }

    /** Keeps page-owned navigation working after leaving the IME-backed search field. */
    static boolean routeSearchKey(boolean searchEditing, boolean searchNavigationFallback, boolean remoteNavigationTarget) {
        return searchEditing || searchNavigationFallback && remoteNavigationTarget;
    }

    static boolean routeFallbackNavigationKey(boolean searchNavigationFallback, boolean remoteNavigationTarget, boolean editing) {
        return searchNavigationFallback && remoteNavigationTarget && !editing;
    }
}
