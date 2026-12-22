// Half of --ui-title-bar-height in app.css, in AppKit points.
const TITLE_BAR_MIDPOINT: f64 = 44.0 / 2.0;

fn vertical_adjustment(target: f64, origin: f64, height: f64) -> f64 {
    target - (origin + height / 2.0)
}

#[cfg(target_os = "macos")]
pub fn center(window: &tauri::Window) {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
    use objc2_foundation::{MainThreadMarker, NSPoint};

    let Some(_main_thread) = MainThreadMarker::new() else {
        return;
    };
    let Ok(handle) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri owns this live NSWindow for the duration of this main-thread callback.
    let native = unsafe { &*handle.cast::<NSWindow>() };
    if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }

    // Window coordinates start at the bottom. Convert into each button's parent
    // so flipped views and AppKit's own title bar insets are accounted for.
    let target = NSPoint::new(0.0, native.frame().size.height - TITLE_BAR_MIDPOINT);
    for kind in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        let Some(button) = native.standardWindowButton(kind) else {
            continue;
        };
        // SAFETY: The live window retains the title bar while we read its view hierarchy.
        let Some(parent) = (unsafe { button.superview() }) else {
            continue;
        };
        // Let AppKit finish laying out the title bar after Tauri resizes it.
        parent.layoutSubtreeIfNeeded();
        let frame = button.frame();
        let alignment = button.alignmentRectForFrame(frame);
        let center = parent.convertPoint_fromView(target, None);
        let delta = vertical_adjustment(center.y, alignment.origin.y, alignment.size.height);
        if delta.abs() > f64::EPSILON {
            let mut origin = frame.origin;
            origin.y += delta;
            button.setFrameOrigin(origin);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_the_visible_control_regardless_of_its_original_position() {
        // A 14pt alignment rectangle belongs at 15..29 in the 44pt title bar.
        assert_eq!(vertical_adjustment(TITLE_BAR_MIDPOINT, 9.0, 14.0), 6.0);
        assert_eq!(vertical_adjustment(TITLE_BAR_MIDPOINT, 17.0, 14.0), -2.0);
        assert_eq!(vertical_adjustment(TITLE_BAR_MIDPOINT, 15.0, 14.0), 0.0);

        // AppKit may use a different control size and a local coordinate origin.
        assert_eq!(vertical_adjustment(20.0, 13.0, 16.0), -1.0);
    }
}
