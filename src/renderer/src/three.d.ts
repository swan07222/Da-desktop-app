// three.js (the workbench's 3D model viewer) is not a dependency of the app: scripts/build-renderer.js puts in a stand-in that
// fails to load (the viewer then says it cannot open) unless the repository has it
declare module 'three';
declare module 'three/addons/*';
