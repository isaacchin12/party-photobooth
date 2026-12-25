# Product

## Register

product

## Users
Party guests, usually in twos and threes, standing in front of an iPad mounted in landscape at a house party at night. They have a drink in one hand, have never seen the booth before, and give it about ten seconds of attention. The host sets the booth up once and then leaves it alone.

## Product Purpose
A self-serve photobooth. A guest taps one button, poses for three photos, and walks away with a branded strip and a GIF on their own phone via a QR code. The free public version (`public/booth.html`) has no server or QR: guests save the strip and GIF on the booth device, and the host customises it in the browser. It succeeds when a night runs with no host intervention and every guest who posed leaves with their photos.

## Brand Personality
Playful, confident, party-grade. The event's art and accent colour carry the theme. The booth chrome stays out of the way so the camera and the strip are the show.

## Anti-references
- Capture pages that scroll. The Booth tab is one fixed screen, like a kiosk or a camera app.
- Settings-heavy "studio" tools. Guests should never see controls they don't need.
- Tiny text and tiny tap targets. Guests read it from arm's length in dim light.

## Design Principles
- Keep the Booth tab on one screen, without scrolling, in iPad landscape from the iPad mini up to the 13" iPad Pro.
- A separate Gallery tab lets guests scroll through the current event's photos, replay GIFs and scan a QR to save them. The Booth tab keeps its fixed-screen capture flow.
- Only one obvious next action at any moment: Start, then pose, then scan (public version: save).
- The camera preview is the largest thing on screen.
- The result (QR code or save buttons, GIF, strip) takes over the screen, so the guest can't miss it.
- The event config supplies the theme, and the chrome is neutral.

## Accessibility & Inclusion
Touch targets of at least 44px, text readable at arm's length, and strong contrast in dim rooms. Motion is limited to state feedback (countdown, flash), and `prefers-reduced-motion` is respected.
