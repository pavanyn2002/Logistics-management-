import { Controller, Get, Param, Query } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { Public } from '../common/auth';
import { notFound } from '../common/errors';
import { CONSENT_TEXTS, ConsentPurpose } from '../domain/consent-texts';
import { LANGUAGES, Language } from '../domain/languages';

class ConsentTextQuery {
  @IsOptional() @IsIn([...LANGUAGES]) lang?: Language;
}

/** The words a person is asked to agree to, for the apps and the sign-up page to show (PRD CMP-7). */
@Controller('public/consent-texts')
export class ConsentTextsController {
  @Public()
  @Get(':purpose')
  get(@Param('purpose') purpose: string, @Query() q: ConsentTextQuery) {
    if (!Object.hasOwn(CONSENT_TEXTS, purpose)) throw notFound('Consent text');
    const t = CONSENT_TEXTS[purpose as ConsentPurpose];
    const language = q.lang ?? 'en';
    return { purpose, version: t.version, language, title: t.title[language], text: t.text[language], languages: LANGUAGES };
  }
}
