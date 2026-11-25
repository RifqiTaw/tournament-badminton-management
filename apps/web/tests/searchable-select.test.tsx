import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SearchableSelect } from '@/components/admin/searchable-select';

const teams = [
  { value: 'team-1', label: 'Agus Hidayat / Agus Pratama' },
  { value: 'team-2', label: 'Budi Santoso / Wayan Arta' },
  { value: 'team-3', label: 'Komang Ari / Made Budi' },
];

function Harness({ onChange = vi.fn() }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <SearchableSelect
      label="Tim untuk PB Nuri A"
      placeholder="— Pilih tim dari pendaftaran —"
      options={teams}
      value={value}
      onChange={(next) => { setValue(next); onChange(next); }}
    />
  );
}

describe('searchable select', () => {
  it('narrows the list by every typed word and picks with a click', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tim untuk PB Nuri A' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Cari tim untuk pb nuri a' }), { target: { value: 'budi made' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Komang Ari / Made Budi' }));
    expect(onChange).toHaveBeenCalledWith('team-3');
    expect(screen.getByRole('button', { name: 'Tim untuk PB Nuri A' })).toHaveTextContent('Komang Ari / Made Budi');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('chooses with the keyboard and says when nothing matches', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tim untuk PB Nuri A' }));
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('Tidak ditemukan.')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'budi' } });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('team-3');
  });

  it('closes on Escape without choosing', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tim untuk PB Nuri A' }));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
