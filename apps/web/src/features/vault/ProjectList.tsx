import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Id, Project } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Badge } from '../../shared/ui/Badge';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

interface ProjectListProps {
  projects: readonly Project[];
  selectedId: Id | null;
  onSelect: (id: Id) => void;
  onCreate: (name: string) => Promise<void>;
}

export function ProjectList({ projects, selectedId, onSelect, onCreate }: ProjectListProps) {
  const [name, setName] = useState('');
  const { run, pending, error } = useAsyncAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await onCreate(name.trim());
      setName('');
    });
  };

  return (
    <nav aria-label="Projects" className="pws-projects">
      <ul>
        {projects.map((project) => (
          <li key={project.id}>
            <Button aria-pressed={project.id === selectedId} onClick={() => onSelect(project.id)}>
              {project.name}
            </Button>
            {project.isPersonal ? <Badge tone="info">personal</Badge> : null}
          </li>
        ))}
      </ul>
      <form aria-label="New project" onSubmit={submit}>
        <ErrorBanner error={error} />
        <Field label="New project name" required value={name} onValueChange={setName} />
        <Button type="submit" disabled={pending || name.trim() === ''}>Create project</Button>
      </form>
    </nav>
  );
}
