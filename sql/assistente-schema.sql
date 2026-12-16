-- Assistente de Atendimento: registro das conversas (extensão do Huggy).
-- Rodar UMA vez no SQL Editor do projeto Supabase PRÓPRIO do assistente (não
-- no projeto das trilhas). O app não executa este arquivo.
--
-- Para que serve: a gestão revisar o que a equipe mais pergunta, artigos que
-- faltam e pontos em que o encaminhamento travou (alertas).
-- Retenção: conversas paradas há mais de 180 dias são apagadas pelo próprio
-- servidor (api/_lib/assistente-registro.js).

create table if not exists assistente_conversas (
  id            uuid primary key,              -- gerado pela extensão, um por conversa
  email         text not null,                 -- quem usou o assistente (equipe interna)
  atendimento   text,                          -- id do chat no Huggy, quando houver
  mensagens     jsonb not null default '[]',   -- [{ papel: 'usuario'|'assistente', texto, em }]
  perguntas     int  not null default 0,
  alertas       int  not null default 0,       -- respostas marcadas com "Ponto de atenção para a gestão"
  criada_em     timestamptz not null default now(),
  atualizada_em timestamptz not null default now()
);

create index if not exists assistente_conversas_atualizada_idx on assistente_conversas (atualizada_em desc);
create index if not exists assistente_conversas_email_idx on assistente_conversas (email);

-- Só o servidor (service role) lê e grava. Sem políticas = ninguém de fora acessa.
alter table assistente_conversas enable row level security;

-- Projetos Supabase novos não dão acesso automático às tabelas criadas por
-- SQL: libera só para o servidor (service_role). anon/authenticated ficam sem acesso.
grant select, insert, update, delete on table assistente_conversas to service_role;

-- Avaliação de cada resposta (👍/👎 no painel). Uma linha por resposta avaliada;
-- clicar de novo troca a nota. "indice" é a posição da resposta em mensagens.
create table if not exists assistente_avaliacoes (
  conversa_id   uuid not null,
  indice        int  not null,
  email         text not null,
  nota          smallint not null check (nota in (-1, 1)),
  comentario    text,
  criada_em     timestamptz not null default now(),
  atualizada_em timestamptz not null default now(),
  primary key (conversa_id, indice)
);
create index if not exists assistente_avaliacoes_atualizada_idx on assistente_avaliacoes (atualizada_em desc);
alter table assistente_avaliacoes enable row level security;
grant select, insert, update, delete on table assistente_avaliacoes to service_role;
