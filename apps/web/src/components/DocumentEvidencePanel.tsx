import { useMemo, useState } from 'react';

export type BoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ExtractedField<T> = {
  value: T | null;
  confidence: number;
  confidenceSource?: 'ocr' | 'heuristic' | 'model' | 'none';
  evidence: string | null;
  pageNumber: number | null;
  boundingBox?: BoundingBox | null;
};

export type ExtractedLineItem = {
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  confidence: number;
  confidenceSource?: 'ocr' | 'heuristic' | 'model' | 'none';
  evidence: string;
  pageNumber: number;
  boundingBox?: BoundingBox | null;
};

export type InvoiceExtractionCandidate = {
  schemaVersion: number;
  extractorProvider?: string;
  extractorVersion?: string;
  documentType: 'invoice' | 'receipt' | 'purchase_order' | 'unknown';
  reviewRequired: true;
  fields: {
    invoiceNumber: ExtractedField<string>;
    supplier: ExtractedField<string>;
    issueDate: ExtractedField<string>;
    dueDate: ExtractedField<string>;
    currency: ExtractedField<string>;
    subtotal: ExtractedField<number>;
    tax: ExtractedField<number>;
    total: ExtractedField<number>;
  };
  lineItems?: ExtractedLineItem[];
  notes: string[];
};

export type OcrPageData = {
  pageNumber: number;
  width?: number;
  height?: number;
  text: string;
  tokens?: Array<{
    text: string;
    confidence: number;
    box: BoundingBox;
  }>;
};

export type DocumentExtraction = {
  provider: string;
  engineVersion: string;
  text: string;
  pages: OcrPageData[];
  structuredData: InvoiceExtractionCandidate | null;
};

export type UploadedDocumentSummary = {
  id: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  status: string;
  downloadUrl: string;
};

type SelectedEvidence = {
  key: string;
  label: string;
  pageNumber: number;
  evidence: string;
  boundingBox: BoundingBox | null;
  confidence: number;
  confidenceSource: string;
};

type Props = {
  document: UploadedDocumentSummary;
  extraction: DocumentExtraction;
  previewUrl: string;
  onApplyCandidate: () => void;
};

export function DocumentEvidencePanel({ document, extraction, previewUrl, onApplyCandidate }: Props) {
  const [selected, setSelected] = useState<SelectedEvidence | null>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);

  const candidate = extraction.structuredData;
  const isImage = document.contentType.startsWith('image/');
  const activePage = useMemo(() => {
    const targetPage = selected?.pageNumber ?? 1;
    return extraction.pages.find((page) => page.pageNumber === targetPage) ?? extraction.pages[0];
  }, [extraction.pages, selected]);

  const pageWidth = activePage?.width ?? imageSize?.width ?? 0;
  const pageHeight = activePage?.height ?? imageSize?.height ?? 0;

  const highlightStyle = useMemo(() => {
    if (!selected?.boundingBox || pageWidth <= 0 || pageHeight <= 0) return null;
    const { x, y, width, height } = selected.boundingBox;
    return {
      left: `${Math.max(0, (x / pageWidth) * 100)}%`,
      top: `${Math.max(0, (y / pageHeight) * 100)}%`,
      width: `${Math.min(100, (width / pageWidth) * 100)}%`,
      height: `${Math.min(100, (height / pageHeight) * 100)}%`,
    };
  }, [selected, pageWidth, pageHeight]);

  const confidenceBadgeLabel = (source?: string) => {
    if (source === 'ocr') return 'OCR token confidence';
    if (source === 'model') return 'Model confidence';
    return 'Rule match';
  };

  return (
    <section className="ocr-result" aria-label="OCR and evidence extraction result">
      <div className="ocr-meta-row">
        <span className="section-kicker">
          DOCUMENT INTELLIGENCE · {extraction.provider} {extraction.engineVersion}
          {candidate?.extractorProvider ? ` · ${candidate.extractorProvider}` : ''}
        </span>
        {candidate && (
          <span className={`doc-kind-pill ${candidate.documentType}`}>
            {candidate.documentType.replace('_', ' ')}
          </span>
        )}
      </div>

      {candidate && (
        <section className="candidate-fields" aria-label="Extracted invoice fields">
          <div className="candidate-heading">
            <strong>Suggested fields &amp; verifiable evidence</strong>
            <span>Click any field to inspect its source · Human review required</span>
          </div>

          {candidate.documentType === 'unknown' ? (
            <p className="muted">No structured financial fields were recognized. Review the OCR text and enter values manually.</p>
          ) : (
            <>
              <div className="evidence-split">
                <div>
                  <div className="candidate-list">
                    {Object.entries(candidate.fields).map(([name, field]) => {
                      const active = selected?.key === `field:${name}`;
                      const clickable = Boolean(field.evidence && field.pageNumber);
                      const label = name.replace(/([A-Z])/g, ' $1');
                      return (
                        <button
                          key={name}
                          type="button"
                          className={`candidate-field ${clickable ? 'interactive' : ''} ${active ? 'active' : ''}`}
                          disabled={!clickable}
                          onClick={() => {
                            if (!field.evidence || !field.pageNumber) return;
                            setSelected({
                              key: `field:${name}`,
                              label,
                              pageNumber: field.pageNumber,
                              evidence: field.evidence,
                              boundingBox: field.boundingBox ?? null,
                              confidence: field.confidence,
                              confidenceSource: field.confidenceSource ?? 'heuristic',
                            });
                          }}
                        >
                          <span className="candidate-label">{label}</span>
                          <strong className="candidate-value">
                            {field.value === null ? 'Not found' : String(field.value)}
                          </strong>
                          {field.evidence && (
                            <small>
                              Page {field.pageNumber}: {field.evidence} · {Math.round(field.confidence * 100)}% {confidenceBadgeLabel(field.confidenceSource)}
                              {field.boundingBox ? ' · Box linked' : ''}
                            </small>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {candidate.lineItems && candidate.lineItems.length > 0 && (
                    <div className="extracted-lines-box">
                      <div className="candidate-heading">
                        <strong>Extracted line items ({candidate.lineItems.length})</strong>
                        <span>Arithmetically verified</span>
                      </div>
                      <div className="extracted-lines-list">
                        {candidate.lineItems.map((item, index) => {
                          const key = `line:${index}`;
                          const active = selected?.key === key;
                          return (
                            <button
                              key={`${item.description}-${index}`}
                              type="button"
                              className={`extracted-line-row ${active ? 'active' : ''}`}
                              onClick={() => setSelected({
                                key,
                                label: `Line item ${index + 1}`,
                                pageNumber: item.pageNumber,
                                evidence: item.evidence,
                                boundingBox: item.boundingBox ?? null,
                                confidence: item.confidence,
                                confidenceSource: item.confidenceSource ?? 'heuristic',
                              })}
                            >
                              <span>
                                <strong>{item.description}</strong>
                                <small>
                                  Page {item.pageNumber} · {Math.round(item.confidence * 100)}% {confidenceBadgeLabel(item.confidenceSource)}
                                </small>
                              </span>
                              <span className="extracted-line-nums">
                                {item.quantity} × {item.unitPrice.toFixed(2)} = <strong>{item.amount.toFixed(2)}</strong>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <button className="primary-btn compact apply-candidate-btn" type="button" onClick={onApplyCandidate}>
                    Transfer fields{candidate.lineItems?.length ? ` & ${candidate.lineItems.length} line item(s)` : ''} to review form
                  </button>
                </div>

                {isImage && (
                  <div className="source-preview-card">
                    <div className="source-preview-head">
                      <strong>Source document preview</strong>
                      <small>{selected ? `Highlighting: ${selected.label}` : 'Select a field to highlight'}</small>
                    </div>
                    <div className="source-image-stage">
                      <img
                        src={previewUrl}
                        alt={`Uploaded document ${document.originalName}`}
                        onLoad={(event) => setImageSize({
                          width: event.currentTarget.naturalWidth,
                          height: event.currentTarget.naturalHeight,
                        })}
                      />
                      {highlightStyle && (
                        <span
                          className="evidence-highlight-box"
                          style={highlightStyle}
                          title={`${selected?.label}: ${selected?.evidence}`}
                        />
                      )}
                    </div>
                    {selected && !selected.boundingBox && (
                      <small className="candidate-note">Matched text is highlighted in the OCR transcript below (no bounding box reported for this field).</small>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {candidate.notes.map((note) => <p className="candidate-note" key={note}>{note}</p>)}
        </section>
      )}

      {extraction.pages.map((page) => {
        const lines = page.text ? page.text.split(/\r?\n/) : [];
        return (
          <details key={page.pageNumber} open={selected ? selected.pageNumber === page.pageNumber : page.pageNumber === 1}>
            <summary>Page {page.pageNumber}{page.width && page.height ? ` (${page.width}×${page.height}px)` : ''}</summary>
            <div className="ocr-transcript">
              {lines.length === 0 ? (
                <p className="muted">No text was detected on this page.</p>
              ) : (
                lines.map((line, index) => {
                  const isHighlighted = Boolean(
                    selected &&
                    selected.pageNumber === page.pageNumber &&
                    line.trim() === selected.evidence.trim(),
                  );
                  return (
                    <div key={`${page.pageNumber}-${index}`} className={`ocr-line ${isHighlighted ? 'highlighted' : ''}`}>
                      {line}
                    </div>
                  );
                })
              )}
            </div>
          </details>
        );
      })}
    </section>
  );
}
