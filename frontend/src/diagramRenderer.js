
const NODE_WIDTH = 180;
const NODE_HEIGHT = 70;

const THEMES = {
  light: {
    nodeFill: "#ffffff",
    nodeStroke: "#64748b",
    nodeText: "#111827",
    edge: "#94a3b8",
    edgeLabel: "#475569",
  },
  dark: {
    nodeFill: "#252936",
    nodeStroke: "#8492a6",
    nodeText: "#f1f5f9",
    edge: "#94a3b8",
    edgeLabel: "#cbd5e1",
  },
};

export function getDiagramBounds(diagram) {
  if (!diagram?.nodes?.length) return null;

  const xs = diagram.nodes.map((node) => node.x);
  const ys = diagram.nodes.map((node) => node.y);

  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(
    ...diagram.nodes.map((node) => node.x + NODE_WIDTH)
  );
  const maxY = Math.max(
    ...diagram.nodes.map((node) => node.y + NODE_HEIGHT)
  );

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function fitDiagramToViewport(diagram, width, height) {
  const bounds = getDiagramBounds(diagram);

  if (!bounds || !width || !height) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }

  const padding = 60;

  const availableWidth = Math.max(1, width - padding * 2);
  const availableHeight = Math.max(1, height - padding * 2);

  const scale = Math.min(
    availableWidth / bounds.width,
    availableHeight / bounds.height,
    1.5
  );

  return {
    scale,
    offsetX:
      (width - bounds.width * scale) / 2 -
      bounds.minX * scale,
    offsetY:
      (height - bounds.height * scale) / 2 -
      bounds.minY * scale,
  };
}

function getNodeCenter(node) {
  return {
    x: node.x + NODE_WIDTH / 2,
    y: node.y + NODE_HEIGHT / 2,
  };
}

function getBoundaryPoint(node, target) {
  const center = getNodeCenter(node);

  const dx = target.x - center.x;
  const dy = target.y - center.y;

  if (dx === 0 && dy === 0) return center;

  const halfWidth = NODE_WIDTH / 2;
  const halfHeight = NODE_HEIGHT / 2;

  const scale = Math.min(
    halfWidth / Math.max(Math.abs(dx), 0.001),
    halfHeight / Math.max(Math.abs(dy), 0.001)
  );

  return {
    x: center.x + dx * scale,
    y: center.y + dy * scale,
  };
}

function drawArrow(ctx, from, to) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const headLength = 10;

  const arrowEnd = {
    x: to.x - headLength * Math.cos(angle),
    y: to.y - headLength * Math.sin(angle),
  };

  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(arrowEnd.x, arrowEnd.y);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - headLength * Math.cos(angle - Math.PI / 6),
    to.y - headLength * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    to.x - headLength * Math.cos(angle + Math.PI / 6),
    to.y - headLength * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fill();
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/);
  const lines = [];
  let line = "";

  for (const word of words) {
    const testLine = line ? `${line} ${word}` : word;

    if (ctx.measureText(testLine).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = testLine;
    }
  }

  if (line) lines.push(line);

  return lines;
}

function drawNode(ctx, node, theme) {
  const { x, y } = node;
  const centerX = x + NODE_WIDTH / 2;
  const centerY = y + NODE_HEIGHT / 2;

  ctx.save();

  ctx.lineWidth = 2;
  ctx.strokeStyle = theme.nodeStroke;
  ctx.fillStyle = theme.nodeFill;

  ctx.beginPath();

  switch (node.type) {
    case "start":
    case "end":
      ctx.roundRect(x, y, NODE_WIDTH, NODE_HEIGHT, 35);
      break;

    case "decision":
      ctx.moveTo(centerX, y);
      ctx.lineTo(x + NODE_WIDTH, centerY);
      ctx.lineTo(centerX, y + NODE_HEIGHT);
      ctx.lineTo(x, centerY);
      ctx.closePath();
      break;

    case "input":
    case "output":
      ctx.moveTo(x + 25, y);
      ctx.lineTo(x + NODE_WIDTH, y);
      ctx.lineTo(x + NODE_WIDTH - 25, y + NODE_HEIGHT);
      ctx.lineTo(x, y + NODE_HEIGHT);
      ctx.closePath();
      break;

    default:
      ctx.roundRect(x, y, NODE_WIDTH, NODE_HEIGHT, 8);
  }

  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = theme.nodeText;
  ctx.font = "14px Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const lines = wrapText(ctx, node.label, NODE_WIDTH - 30);
  const lineHeight = 18;
  const maxLines = Math.floor((NODE_HEIGHT - 12) / lineHeight);
  const visibleLines = lines.slice(0, maxLines);

  if (lines.length > maxLines && visibleLines.length) {
    const lastIndex = visibleLines.length - 1;
    let lastLine = visibleLines[lastIndex];

    while (
      lastLine.length > 0 &&
      ctx.measureText(`${lastLine}...`).width > NODE_WIDTH - 30
    ) {
      lastLine = lastLine.slice(0, -1);
    }

    visibleLines[lastIndex] = `${lastLine}...`;
  }

  const startY =
    centerY - ((visibleLines.length - 1) * lineHeight) / 2;

  visibleLines.forEach((line, index) => {
    ctx.fillText(line, centerX, startY + index * lineHeight);
  });

  ctx.restore();
}

export function drawDiagram(ctx, diagram, viewport = null, mode = "light") {
  if (!ctx || !diagram?.nodes?.length) return;

  const canvasWidth = ctx.canvas.clientWidth || ctx.canvas.width;
  const canvasHeight = ctx.canvas.clientHeight || ctx.canvas.height;

  const view =
    viewport ||
    fitDiagramToViewport(diagram, canvasWidth, canvasHeight);

  const theme = THEMES[mode] || THEMES.light;

  const nodes = new Map(
    diagram.nodes.map((node) => [node.id, node])
  );

  ctx.save();

  ctx.translate(view.offsetX, view.offsetY);
  ctx.scale(view.scale, view.scale);

  ctx.strokeStyle = theme.edge;
  ctx.fillStyle = theme.edge;
  ctx.lineWidth = 2;

  diagram.edges?.forEach((edge) => {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);

    if (!source || !target) return;

    const sourceCenter = getNodeCenter(source);
    const targetCenter = getNodeCenter(target);

    const from = getBoundaryPoint(source, targetCenter);
    const to = getBoundaryPoint(target, sourceCenter);

    drawArrow(ctx, from, to);

    if (edge.label) {
      const midX = (from.x + to.x) / 2;
      const midY = (from.y + to.y) / 2;

      ctx.save();
      ctx.fillStyle = theme.edgeLabel;
      ctx.font = "12px Arial";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      ctx.fillText(edge.label, midX, midY - 8);

      ctx.restore();
    }
  });

  diagram.nodes.forEach((node) => {
    drawNode(ctx, node, theme);
  });

  ctx.restore();
}
