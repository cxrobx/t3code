#import <UIKit/UIKit.h>
#import <objc/runtime.h>

// CX fork: select part of a block quote. react-native-enriched-markdown gives each quote a long-press
// menu for the whole block, which beats word selection, and the quote's text gets no selection menu of
// its own, so no Cite. The library ships as a tarball a pnpm patch can't touch (deps/README.md), so
// this changes its quote class at launch. fork/patch-markers.txt checks the names used here, and a
// missing one leaves the library as it was.

@interface NSObject (CXQuoteContainer)
- (void)copyPlainTextToPasteboard;
@end

typedef UIMenu * (*CXEditMenu)(id, SEL, UITextView *, NSRange, NSArray<UIMenuElement *> *);
typedef UIContextMenuConfiguration * (*CXBlockMenu)(id, SEL, UIContextMenuInteraction *, CGPoint);

@interface CXQuoteSelection : NSObject
@end

@implementation CXQuoteSelection

+ (void)load
{
  Class quote = NSClassFromString(@"ENRMBlockquoteContainerView");
  Class message = NSClassFromString(@"EnrichedMarkdown");
  SEL blockMenu = @selector(contextMenuInteraction:configurationForMenuAtLocation:);
  SEL editMenu = @selector(textView:editMenuForTextInRange:suggestedActions:);
  Method blockMethod = class_getInstanceMethod(quote, blockMenu);
  Method editMethod = class_getInstanceMethod(message, editMenu);
  if (!blockMethod || !editMethod || class_getInstanceMethod(quote, editMenu)) {
    NSLog(@"[CXFork] Quote text selection is off: react-native-enriched-markdown changed.");
    return;
  }

  // On the text, the press belongs to selection. The bar and the gaps keep the whole-quote menu.
  CXBlockMenu originalBlockMenu = (CXBlockMenu)method_getImplementation(blockMethod);
  method_setImplementation(
      blockMethod,
      imp_implementationWithBlock(^UIContextMenuConfiguration *(UIView *view, UIContextMenuInteraction *interaction,
                                                                CGPoint location) {
        for (UIView *hit = [view hitTest:location withEvent:nil]; hit && hit != view; hit = hit.superview) {
          if ([hit isKindOfClass:[UITextView class]]) {
            return nil;
          }
        }
        return originalBlockMenu(view, blockMenu, interaction, location);
      }));

  // The quote is its text's delegate. The message view around it builds the menu for normal reply text.
  IMP selectionMenu = imp_implementationWithBlock(^UIMenu *(UIView *view, UITextView *textView, NSRange range,
                                                            NSArray<UIMenuElement *> *suggestedActions) {
    UIView *outerQuote = view;
    UIView *ancestor = view.superview;
    while (ancestor && ![ancestor isKindOfClass:message]) {
      if ([ancestor isKindOfClass:quote]) {
        outerQuote = ancestor;
      }
      ancestor = ancestor.superview;
    }
    if (!ancestor) {
      return nil;
    }
    UIMenu *menu = ((CXEditMenu)method_getImplementation(editMethod))(ancestor, editMenu, textView, range,
                                                                      suggestedActions);
    if (![outerQuote respondsToSelector:@selector(copyPlainTextToPasteboard)]) {
      return menu;
    }
    UIAction *copyQuote = [UIAction actionWithTitle:@"Copy Whole Quote"
                                              image:[UIImage systemImageNamed:@"text.quote"]
                                         identifier:nil
                                            handler:^(__unused UIAction *action) {
                                              [outerQuote copyPlainTextToPasteboard];
                                            }];
    return [menu menuByReplacingChildren:[menu.children arrayByAddingObject:copyQuote]];
  });
  class_addMethod(quote, editMenu, selectionMenu, method_getTypeEncoding(editMethod));
}

@end
