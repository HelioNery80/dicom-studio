# DICOM Studio — pós-processamento de imagem de RM

Aplicativo web da **Nery Solution Medical** que faz **pós-processamento de imagem**:
melhora a qualidade (redução de ruído) e a resolução (super-resolução) de séries de
ressonância magnética. **Não emite diagnóstico nem laudo** e não substitui a avaliação
do médico. A série original nunca é alterada.

Sistema criado por Hélio Nery.

## 1. Onde o sistema está

| Item | Endereço / local | Para que serve |
|---|---|---|
| Site (página de apresentação) | https://helionery80.github.io/dicom-studio/ | Página pública com o que o app faz, campanha e botão para abrir. |
| Aplicativo | https://helionery80.github.io/dicom-studio/app/ | O programa em si, roda no navegador. |
| Código-fonte | https://github.com/HelioNery80/dicom-studio (branch `main`) | Repositório público. Cada envio para `main` atualiza o site em cerca de 1 minuto. |
| Hospedagem | GitHub Pages (pasta raiz da branch `main`) | Serve os arquivos. Gratuito. |

O app roda **inteiramente no navegador**: as imagens não saem do computador do usuário.
Não há banco de dados, login nem servidor — por isso não precisa de Supabase (diferente
da Agenda de Tomografia).

## 2. Arquivos do projeto

| Arquivo | O que faz |
|---|---|
| `index.html` | Página de apresentação (campanha, o que o app faz, comparativo antes/depois, botões). |
| `app/index.html` | O aplicativo: abre arquivos/pasta DICOM, redução de ruído (NLM, bilateral, difusão, IA Noise2Void/zero-shot), super-resolução (2×/3×/4×), prévia ao vivo, exportação. |
| `img/` | Logo, imagens antes/depois, captura do app e o vídeo de demonstração. |
| `LICENSE` | Licença de uso. |
| `.nojekyll` | Faz o GitHub Pages servir os arquivos sem processamento. |

### Versões licenciadas (sem exportar)
Para cada avaliador é gerada uma cópia do app com a aba **Exportar** desativada
(ex.: Felipe, Rodrigo, Natália, Renato). Elas são publicadas como artifacts do Claude,
separadas deste repositório.

## 3. Como atualizar e publicar

| Passo | O que acontece |
|---|---|
| 1. Alterar os arquivos | Mudanças feitas no código do repositório `dicom-studio`. |
| 2. Enviar para o GitHub | Envio (push) para a branch `main`. |
| 3. GitHub Pages publica | Em cerca de 1 minuto o site mostra a versão nova. |
| 4. Recarregar | Quem estiver com a página aberta recarrega (Ctrl+F5). |

## 4. Cuidados

- O repositório é público: o código pode ser visto. Não há dados de paciente no código —
  o processamento acontece no navegador do usuário e nada é enviado para fora.
- O app faz **apenas** pós-processamento de imagem (qualidade e resolução). Não dá
  diagnóstico, não gera laudo nem pré-laudo.
