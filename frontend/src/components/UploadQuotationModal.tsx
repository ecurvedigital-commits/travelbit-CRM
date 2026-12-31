import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Sparkles } from 'lucide-react';
import { api } from '../services/api';
import { Field, Input, Modal, Select, Textarea, useToast } from './ui';
import { inr } from '../utils/format';
import { useFileViewer } from './files/FileViewer';
import { ACCEPT } from './files/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function UploadQuotationModal({
  open,
  onClose,
  fixedEnquiryId,
}: {
  open: boolean;
  onClose: () => void;
  fixedEnquiryId?: string;
}) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const viewer = useFileViewer();

  const [enquiryId, setEnquiryId] = useState(fixedEnquiryId ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [totalAmount, setTotalAmount] = useState('');
  const [adults, setAdults] = useState('');
  const [notes, setNotes] = useState('');
  const [previewText, setPreviewText] = useState('');
  const [sendWa, setSendWa] = useState(false);
  const [sendEmail, setSendEmail] = useState(false);

  const activeEnquiryId = fixedEnquiryId ?? enquiryId;

  const enquiries = useQuery<{ items: any[] }>({
    queryKey: ['enquiries', 'picker'],
    queryFn: () => api.get('/enquiries?pageSize=100'),
    enabled: open && !fixedEnquiryId,
  });

  const parse = useMutation({
    mutationFn: async (f: File) => {
      const fd = new FormData();
      fd.append('file', f);
      return api.post<{ title: string; totalAmount: number; adults?: number; previewText?: string }>('/quotations/parse-file', fd);
    },
    onSuccess: (r) => {
      if (r.title && !title) setTitle(r.title);
      if (r.totalAmount > 0) setTotalAmount(String(r.totalAmount));
      if (r.adults) setAdults(String(r.adults));
      setPreviewText(r.previewText || '');
    },
    onError: () => {},
  });

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Select a quotation file');
      const fd = new FormData();
      fd.append('file', file);
      fd.append('enquiryId', activeEnquiryId);
      if (title.trim()) fd.append('title', title.trim());
      if (totalAmount !== '') fd.append('totalAmount', totalAmount);
      if (adults !== '') fd.append('adults', adults);
      if (notes.trim()) fd.append('notes', notes.trim());
      const q = await api.post<any>('/quotations/upload', fd);
      const channels = [...(sendWa ? ['WHATSAPP'] : []), ...(sendEmail ? ['EMAIL'] : [])];
      if (channels.length) {
        await api.post(`/quotations/${q.id}/send`, { channels });
      }
      return q;
    },
    onSuccess: (q) => {
      qc.invalidateQueries({ queryKey: ['quotations'] });
      qc.invalidateQueries({ queryKey: ['enquiry', activeEnquiryId] });
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(sendWa || sendEmail ? 'Quotation uploaded & sent' : 'Quotation uploaded');
      setFile(null);
      setTitle('');
      setTotalAmount('');
      setAdults('');
      setNotes('');
      setPreviewText('');
      onClose();
      nav(`/quotations/${q.id}?enquiry=${activeEnquiryId}`);
    },
    onError: toast.error,
  });

  const onFilePick = (f: File | null) => {
    setFile(f);
    setPreviewText('');
    if (f) {
      setTitle(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
      parse.mutate(f);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Upload quotation file"
      footer={
        <>
          <button className="btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!activeEnquiryId || !file || upload.isPending} onClick={() => upload.mutate()}>
            {upload.isPending ? 'Uploading…' : sendWa || sendEmail ? 'Upload & Send' : 'Upload & Save'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {!fixedEnquiryId && (
          <Field label="Enquiry">
            <Select
              value={enquiryId}
              onChange={(e) => setEnquiryId(e.target.value)}
              placeholder="Choose an enquiry…"
              options={(enquiries.data?.items || []).map((e: any) => ({
                value: e.id,
                label: `${e.code} · ${e.customer?.name || 'Customer'} (${e.destination?.name || e.packageName || 'Trip'})`,
              }))}
            />
          </Field>
        )}

        <Field label="Quotation file (PDF, Word, Excel, image or text)">
          <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-ink-line bg-slate-50 px-4 py-4 text-center hover:border-forest">
            <FileUp className="h-6 w-6 text-forest" />
            <span className="text-sm font-medium text-ink">{file ? file.name : 'Click to choose any quotation file'}</span>
            <span className="text-xs text-ink-muted">
              {file ? `${(file.size / 1024).toFixed(1)} KB · Auto-reading details…` : 'PDF, DOCX, XLSX, JPG, PNG, TXT (max 20 MB)'}
            </span>
            <input type="file" accept={ACCEPT} className="hidden" onChange={(e) => onFilePick(e.target.files?.[0] ?? null)} />
          </label>
          {file && (
            <button type="button" className="mt-1 text-xs font-semibold text-forest underline" onClick={() => viewer.open({ name: file.name, local: file })}>
              Preview file
            </button>
          )}
        </Field>

        {parse.isPending && (
          <div className="flex items-center gap-2 text-xs text-forest">
            <Sparkles className="h-3.5 w-3.5 animate-pulse" /> Reading quotation details from file…
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Quotation title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Himachal 4N/5D Package" />
          </Field>
          <Field label={`Total amount (₹)${totalAmount ? ` · ${inr(Number(totalAmount) || 0)}` : ''}`}>
            <Input type="number" min={0} value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} placeholder="Auto-detected or enter" />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Adults / Pax (optional)">
            <Input type="number" min={1} value={adults} onChange={(e) => setAdults(e.target.value)} placeholder="Auto from enquiry" />
          </Field>
          <Field label="Send immediately (optional)">
            <div className="flex h-9 items-center gap-4 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={sendWa} onChange={(e) => setSendWa(e.target.checked)} /> WhatsApp
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} /> Email
              </label>
            </div>
          </Field>
        </div>

        <Field label="Notes (optional)">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional message or notes" />
        </Field>

        {previewText && (
          <div className="rounded-lg border border-ink-line bg-slate-50 p-2 text-[11px] text-ink-muted">
            <div className="mb-0.5 font-semibold text-forest">Auto-read preview</div>
            <div className="line-clamp-3">{previewText}</div>
          </div>
        )}
      </div>
    </Modal>
  );
}
