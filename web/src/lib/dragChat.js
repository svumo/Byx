// A chat row being dragged out of the sidebar (ui/sidebarRows.js sets it, ui/mux.js reads it while it is over a window). A drag only says its id on drop,
// so the id is kept here for the drag's whole life.
let cur = "";
export const setDragChat = (id) => { cur = String(id || ""); };
export const dragChat = () => cur;
