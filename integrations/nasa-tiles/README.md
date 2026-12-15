# NASA 3D Tiles option

`3d-tiles-renderer` (NASA-AMMOS, Apache-2.0) is a bundled dependency. OrigOath does not have to use it.

A world turns it on with `tilesetUrl`. Without that field, streaming stays on the heightfield. With the field, the tiles renderer is created and waits for `attachTilesRenderer(renderer, camera)`. The heightfield is still the ground while tiles load or if no camera is attached.

No planetary dataset is included. Point `tilesetUrl` at a tileset you have the rights to use.
