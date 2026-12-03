// Physical dimensions in millimetres, shared by storage and the rack drawing.
export const shelfWidth = 700;
export const endClearance = 20;
export const usableWidth = shelfWidth - endClearance * 2;
export const shelvesPerBay = 8;
export const maxBays = 12;
export const binSizes = {
  small: { label: "Small", body: 100, dock: 110, colour: "#042f56" },
  medium: { label: "Medium", body: 150, dock: 160, colour: "#ae96d4" },
  large: { label: "Large", body: 200, dock: 210, colour: "#f99963" }
};

export function bayName(bay) { return String.fromCharCode(64 + bay); }

export function rackAddress({ bay, shelf, offset }) {
  return [bayName(bay), String(shelf).padStart(2, "0"), String(offset / 10 + 1).padStart(2, "0")].join("-");
}

export function fitBin(size, positions, previousOffset) {
  const width = binSizes[size].dock;
  const fits = offset => offset >= 0 && offset + width <= usableWidth &&
    !positions.some(position => offset < position.offset + binSizes[position.size].dock && offset + width > position.offset);
  if (previousOffset !== undefined && fits(previousOffset)) return previousOffset;
  // Placing a bin never shifts its neighbours or changes their addresses.
  for (let offset = 0; offset <= usableWidth - width; offset += 10) {
    if (fits(offset)) return offset;
  }
  return null;
}
