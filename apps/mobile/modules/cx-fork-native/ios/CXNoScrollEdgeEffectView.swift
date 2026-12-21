import ExpoModulesCore
import UIKit

/// Wraps a small scroll view that sits in the composer, such as the side chats strip. UIKit can
/// attach a nearby bar's scroll-edge effect to any scroll view (the iPhone Duo's vertical bar, the
/// header), and in a strip only a line tall that blur covers everything in it. Upstream hides these
/// effects on the composer's text view for the same reason (#30138). This view hides all four on
/// the first scroll view under it, and puts the defaults back before it leaves the window, because
/// Fabric recycles scroll views.
final class CXNoScrollEdgeEffectView: ExpoView {
  private weak var scrollView: UIScrollView?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { release() } else { setNeedsLayout() }
  }

  override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    setNeedsLayout()
  }

  override func willRemoveSubview(_ subview: UIView) {
    if let scrollView, scrollView.isDescendant(of: subview) { release() }
    super.willRemoveSubview(subview)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, let found = findScrollView() else { return }
    if found !== scrollView {
      release()
      scrollView = found
    }
    setHidden(true, on: found)
  }

  private func release() {
    if let scrollView { setHidden(false, on: scrollView) }
    scrollView = nil
  }

  private func setHidden(_ hidden: Bool, on scrollView: UIScrollView) {
    if #available(iOS 26.0, *) {
      for edge in [
        scrollView.topEdgeEffect, scrollView.leftEdgeEffect, scrollView.bottomEdgeEffect,
        scrollView.rightEdgeEffect,
      ] where edge.isHidden != hidden {
        edge.isHidden = hidden
      }
    }
  }

  /// React Native's scroll view component puts its UIScrollView a level or two down; never walk
  /// into a scroll view's content.
  private func findScrollView() -> UIScrollView? {
    var level: [UIView] = subviews
    for _ in 0..<4 {
      var next: [UIView] = []
      for view in level {
        if let scrollView = view as? UIScrollView { return scrollView }
        next.append(contentsOf: view.subviews)
      }
      level = next
    }
    return nil
  }
}
