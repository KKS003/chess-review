import { Chessboard as BaseChessboard } from './cm-chessboard/src/Chessboard.js';
export { BORDER_TYPE } from './cm-chessboard/src/Chessboard.js';

const assetsUrl = new URL('./cm-chessboard/assets/', import.meta.url).href;

export class Chessboard extends BaseChessboard {
  constructor(element, options = {}) {
    super(element, { ...options, assetsUrl });
  }
}