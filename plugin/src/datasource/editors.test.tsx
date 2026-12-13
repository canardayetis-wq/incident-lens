import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConfigEditor } from './ConfigEditor';
import { QueryEditor } from './QueryEditor';
import { TasksQuery } from './types';

describe('QueryEditor', () => {
  const setup = (query: Partial<TasksQuery>, labelValues = jest.fn().mockResolvedValue([])) => {
    const onChange = jest.fn();
    const onRunQuery = jest.fn();
    const props = { query: { refId: 'A', ...query }, onChange, onRunQuery, datasource: { labelValues } };
    render(<QueryEditor {...(props as unknown as React.ComponentProps<typeof QueryEditor>)} />);
    return { onChange, onRunQuery };
  };

  it('shows the fields of the chosen query type', async () => {
    setup({ queryType: 'requests' });
    expect(await screen.findByText('Limit')).toBeInTheDocument();
    expect(screen.queryByText('Metric')).not.toBeInTheDocument();
    expect(screen.queryByText('History (s)')).not.toBeInTheDocument();
  });

  it('switches the type and runs the query', async () => {
    const { onChange, onRunQuery } = setup({});
    fireEvent.click(await screen.findByRole('radio', { name: 'Live stream' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ refId: 'A', queryType: 'live', historySec: 300 }));
    expect(onRunQuery).toHaveBeenCalledTimes(1);
  });

  it('commits a number on blur, inside the limits', async () => {
    const { onChange } = setup({ queryType: 'live' });
    const input = await screen.findByDisplayValue('300');
    fireEvent.change(input, { target: { value: '99999' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ historySec: 3600 }));
  });

  it('still works when the routes cannot be loaded', async () => {
    setup({}, jest.fn().mockRejectedValue(new Error('down')));
    expect(await screen.findByText('Routes')).toBeInTheDocument();
  });
});

describe('ConfigEditor', () => {
  it('asks for an http address and saves it for the server-side proxy', () => {
    const onOptionsChange = jest.fn();
    const props = { options: { url: 'proxy:9092', jsonData: {} }, onOptionsChange };
    render(<ConfigEditor {...(props as unknown as React.ComponentProps<typeof ConfigEditor>)} />);
    expect(screen.getByText(/starts with http/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('http://proxy:9092'), { target: { value: ' http://p:1 ' } });
    expect(onOptionsChange).toHaveBeenCalledWith(expect.objectContaining({ url: 'http://p:1', access: 'proxy' }));
  });
});
